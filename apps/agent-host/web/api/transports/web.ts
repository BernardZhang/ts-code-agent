import {
  activitySnapshotSchema,
  HostErrorCode,
} from '../../../src/ui-contract.js';
import { HostRequestError, parseHostError } from '../host-error.js';
import type {
  ActivityObserver,
  ActivityTransport,
  HostTransport,
  TransportRequestOptions,
  TransportResponse,
} from './transport.js';

export interface WebTransportOptions {
  fetchImpl?: typeof fetch;
  readLocationHash?: () => string;
  clearLocationHash?: () => void;
  apiPrefix?: string;
}

export function createWebTransport(
  options: WebTransportOptions = {},
): HostTransport {
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiPrefix = options.apiPrefix ?? '/api';
  const readHash =
    options.readLocationHash ??
    (() => (typeof location !== 'undefined' ? location.hash : ''));
  const clearHash =
    options.clearLocationHash ??
    (() => {
      if (typeof history !== 'undefined' && typeof location !== 'undefined') {
        history.replaceState(null, '', location.pathname + location.search);
      }
    });

  let sessionReady = false;
  let pendingSession: Promise<void> | undefined;
  let cachedKey: string | undefined;

  function readBootstrapKey(): string | undefined {
    const hashKey = new URLSearchParams(readHash().replace(/^#/u, '')).get(
      'key',
    );
    if (hashKey) {
      cachedKey = hashKey;
      clearHash();
    }
    return cachedKey;
  }

  function waitWithSignal(
    promise: Promise<void>,
    signal?: AbortSignal,
  ): Promise<void> {
    if (!signal) {
      return promise;
    }
    if (signal.aborted) {
      return Promise.reject(
        signal.reason ??
          new DOMException('The operation was aborted.', 'AbortError'),
      );
    }
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        reject(
          signal.reason ??
            new DOMException('The operation was aborted.', 'AbortError'),
        );
      };
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        },
        (error: unknown) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });
  }

  async function ensureSession(signal?: AbortSignal): Promise<void> {
    if (sessionReady) {
      return;
    }
    if (pendingSession) {
      return waitWithSignal(pendingSession, signal);
    }
    const key = readBootstrapKey();
    if (!key) {
      sessionReady = true;
      return;
    }
    const exchange = (async () => {
      const response = await fetchImpl(apiPrefix + '/session', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + key },
      });
      if (!response.ok) {
        const raw = await response.text();
        throw parseHostError(response.status, raw);
      }
      cachedKey = undefined;
      sessionReady = true;
    })();
    pendingSession = exchange;
    const clearPending = () => {
      if (pendingSession === exchange) {
        pendingSession = undefined;
      }
    };
    exchange.then(clearPending, clearPending);
    return waitWithSignal(exchange, signal);
  }

  return {
    ensureSession,
    async request(
      path: string,
      requestOptions?: TransportRequestOptions,
    ): Promise<TransportResponse> {
      await ensureSession(requestOptions?.signal);
      const method = requestOptions?.method ?? 'GET';
      const response = await fetchImpl(apiPrefix + path, {
        method,
        ...(requestOptions?.body !== undefined
          ? {
              headers: { 'Content-Type': 'application/json' },
              body: requestOptions.body,
            }
          : {}),
        ...(requestOptions?.signal ? { signal: requestOptions.signal } : {}),
      });
      const body = await response.text();
      return { status: response.status, body };
    },
  };
}

export interface EventSourceLike {
  onmessage: ((event: { data: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  close(): void;
}

export interface WebActivityTransportOptions {
  ensureSession?: (signal?: AbortSignal) => Promise<void>;
  createEventSource?: (url: string) => EventSourceLike;
  streamUrl?: string;
  reconnectDelayMs?: number;
  windowTarget?: Pick<
    Window,
    'addEventListener' | 'removeEventListener'
  > | null;
}

export function createWebActivityTransport(
  options: WebActivityTransportOptions = {},
): ActivityTransport {
  const streamUrl = options.streamUrl ?? '/api/activity/stream';
  const reconnectDelayMs = options.reconnectDelayMs ?? 1_500;
  const createEventSource: (url: string) => EventSourceLike =
    options.createEventSource ??
    ((url: string) => {
      const nativeSource = new EventSource(url);
      return {
        get onmessage() {
          return nativeSource.onmessage as
            | ((event: { data: string }) => void)
            | null;
        },
        set onmessage(handler: ((event: { data: string }) => void) | null) {
          nativeSource.onmessage = handler
            ? (event: MessageEvent<unknown>) => {
                handler({ data: String(event.data) });
              }
            : null;
        },
        get onerror() {
          return nativeSource.onerror as ((event: unknown) => void) | null;
        },
        set onerror(handler: ((event: unknown) => void) | null) {
          nativeSource.onerror = handler
            ? (event: Event) => {
                handler(event);
              }
            : null;
        },
        close() {
          nativeSource.close();
        },
      };
    });
  const windowTarget =
    options.windowTarget !== undefined
      ? options.windowTarget
      : typeof window !== 'undefined'
        ? window
        : null;

  return {
    subscribe(observer: ActivityObserver, signal: AbortSignal): () => void {
      let stopped = signal.aborted;
      let source: EventSourceLike | undefined;
      let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

      const closeSource = () => {
        if (source) {
          source.onmessage = null;
          source.onerror = null;
          source.close();
          source = undefined;
        }
      };

      const scheduleReconnect = () => {
        if (stopped || reconnectTimer !== undefined) {
          return;
        }
        reconnectTimer = setTimeout(() => {
          reconnectTimer = undefined;
          void connect();
        }, reconnectDelayMs);
      };

      const handleDisconnect = (error: unknown) => {
        if (stopped) {
          return;
        }
        closeSource();
        observer.onDisconnect(error);
        scheduleReconnect();
      };

      const onOnline = () => {
        if (stopped) {
          return;
        }
        if (reconnectTimer !== undefined) {
          clearTimeout(reconnectTimer);
          reconnectTimer = undefined;
        }
        void connect();
      };

      const onOffline = () => {
        handleDisconnect(
          new HostRequestError({
            status: 0,
            code: HostErrorCode.HOST_ERROR,
          }),
        );
      };

      const connect = async () => {
        if (stopped) {
          return;
        }
        try {
          await options.ensureSession?.(signal);
        } catch (error) {
          handleDisconnect(error);
          return;
        }
        if (stopped) {
          return;
        }
        closeSource();
        const nextSource = createEventSource(streamUrl);
        source = nextSource;
        nextSource.onmessage = (event) => {
          if (stopped || source !== nextSource) {
            return;
          }
          try {
            const snapshot = activitySnapshotSchema.parse(
              JSON.parse(event.data),
            );
            observer.onSnapshot(snapshot);
          } catch (error) {
            handleDisconnect(error);
          }
        };
        nextSource.onerror = (event) => {
          if (stopped || source !== nextSource) {
            return;
          }
          handleDisconnect(event);
        };
      };

      const cleanup = () => {
        if (stopped) {
          return;
        }
        stopped = true;
        closeSource();
        if (reconnectTimer !== undefined) {
          clearTimeout(reconnectTimer);
          reconnectTimer = undefined;
        }
        windowTarget?.removeEventListener('online', onOnline);
        windowTarget?.removeEventListener('offline', onOffline);
        signal.removeEventListener('abort', cleanup);
      };

      if (stopped) {
        return cleanup;
      }
      signal.addEventListener('abort', cleanup, { once: true });
      windowTarget?.addEventListener('online', onOnline);
      windowTarget?.addEventListener('offline', onOffline);
      void connect();
      return cleanup;
    },
  };
}
