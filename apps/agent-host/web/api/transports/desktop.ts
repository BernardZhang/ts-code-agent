import {
  activitySnapshotSchema,
  type AgentDesktop,
} from '../../../src/ui-contract.js';
import type {
  ActivityObserver,
  ActivityTransport,
  HostTransport,
  TransportRequestOptions,
  TransportResponse,
} from './transport.js';

function createAbortError(signal: AbortSignal): unknown {
  return (
    signal.reason ??
    new DOMException('The operation was aborted.', 'AbortError')
  );
}

export const IPC_DEBUG_STORAGE_KEY = 'agent.debug.ipc';

function readIpcDebugMode(): 'off' | 'normal' | 'all' {
  try {
    if (typeof localStorage === 'undefined') {
      return 'off';
    }
    const raw = localStorage.getItem(IPC_DEBUG_STORAGE_KEY);
    if (raw === 'all') {
      return 'all';
    }
    if (raw === '1' || raw === 'true') {
      return 'normal';
    }
  } catch {
    return 'off';
  }
  return 'off';
}

function safeParseDebugPayload(raw: string | undefined): unknown {
  if (raw === undefined) {
    return undefined;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return raw.length > 500 ? `${raw.slice(0, 500)}…` : raw;
  }
}

function logIpcExchange(entry: {
  method: 'GET' | 'POST';
  path: string;
  requestBody?: string | undefined;
  response?: TransportResponse;
  error?: unknown;
  durationMs: number;
}): void {
  const mode = readIpcDebugMode();
  if (mode === 'off') {
    return;
  }
  if (mode === 'normal' && entry.path === '/activity') {
    return;
  }
  const statusLabel = entry.response ? String(entry.response.status) : 'ERROR';
  const title = `[IPC] ${entry.method} ${entry.path} → ${statusLabel} (${entry.durationMs}ms)`;
  if (
    entry.path.startsWith('/conversation') ||
    entry.path.startsWith('/tasks')
  ) {
    console.groupCollapsed(title);
    console.groupEnd();
    return;
  }
  if (typeof console.groupCollapsed === 'function') {
    console.groupCollapsed(title);
    if (entry.requestBody !== undefined) {
      console.log('request:', safeParseDebugPayload(entry.requestBody));
    }
    if (entry.response) {
      console.log('response:', safeParseDebugPayload(entry.response.body));
    }
    if (entry.error !== undefined) {
      console.error('error:', entry.error);
    }
    console.groupEnd();
  }
}

export function createDesktopTransport(desktop: AgentDesktop): HostTransport {
  return {
    observeConversation: desktop.observeConversation,
    async request(
      path: string,
      options?: TransportRequestOptions,
    ): Promise<TransportResponse> {
      const signal = options?.signal;
      if (signal?.aborted) {
        throw createAbortError(signal);
      }
      const method = options?.method ?? 'GET';
      const startedAt = Date.now();
      const ipcPromise = desktop.request(path, method, options?.body).then(
        (response) => {
          logIpcExchange({
            method,
            path,
            requestBody: options?.body,
            response,
            durationMs: Date.now() - startedAt,
          });
          return response;
        },
        (error: unknown) => {
          logIpcExchange({
            method,
            path,
            requestBody: options?.body,
            error,
            durationMs: Date.now() - startedAt,
          });
          throw error;
        },
      );
      if (!signal) {
        return ipcPromise;
      }
      return new Promise<TransportResponse>((resolve, reject) => {
        const onAbort = () => {
          reject(createAbortError(signal));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        ipcPromise.then(
          (result) => {
            signal.removeEventListener('abort', onAbort);
            if (!signal.aborted) {
              resolve(result);
            }
          },
          (error: unknown) => {
            signal.removeEventListener('abort', onAbort);
            if (!signal.aborted) {
              reject(error);
            }
          },
        );
      });
    },
    selectWorkspace() {
      return desktop.selectWorkspace();
    },
    selectProjectFolder() {
      return desktop.selectProjectFolder();
    },
  };
}

export interface DesktopActivityPollingOptions {
  idleIntervalMs?: number;
  activeIntervalMs?: number;
  hasActiveRuns?: () => boolean;
}

export function createDesktopActivityTransport(
  transport: HostTransport,
  options: DesktopActivityPollingOptions = {},
): ActivityTransport {
  const idleIntervalMs = options.idleIntervalMs ?? 800;
  const activeIntervalMs = options.activeIntervalMs ?? 180;

  return {
    subscribe(observer: ActivityObserver, signal: AbortSignal): () => void {
      let stopped = signal.aborted;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let inFlightController: AbortController | undefined;

      const cleanup = () => {
        if (stopped) {
          return;
        }
        stopped = true;
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        inFlightController?.abort();
        inFlightController = undefined;
        signal.removeEventListener('abort', cleanup);
      };

      if (stopped) {
        return cleanup;
      }
      signal.addEventListener('abort', cleanup, { once: true });

      const scheduleNext = () => {
        if (stopped) {
          return;
        }
        const delay = options.hasActiveRuns?.()
          ? activeIntervalMs
          : idleIntervalMs;
        timer = setTimeout(() => {
          timer = undefined;
          void poll();
        }, delay);
      };

      const poll = async () => {
        if (stopped) {
          return;
        }
        const controller = new AbortController();
        inFlightController = controller;
        try {
          const result = await transport.request('/activity', {
            method: 'GET',
            signal: controller.signal,
          });
          if (stopped) {
            return;
          }
          if (result.status < 200 || result.status >= 300) {
            throw new Error(`Activity request failed (${result.status}).`);
          }
          const snapshot = activitySnapshotSchema.parse(
            JSON.parse(result.body),
          );
          if (!stopped) {
            observer.onSnapshot(snapshot);
          }
        } catch (error) {
          if (!stopped) {
            observer.onDisconnect(error);
          }
        } finally {
          if (inFlightController === controller) {
            inFlightController = undefined;
          }
          scheduleNext();
        }
      };

      void poll();
      return cleanup;
    },
  };
}
