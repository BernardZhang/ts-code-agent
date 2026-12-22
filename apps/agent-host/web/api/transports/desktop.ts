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

export function createDesktopTransport(desktop: AgentDesktop): HostTransport {
  return {
    async request(
      path: string,
      options?: TransportRequestOptions,
    ): Promise<TransportResponse> {
      const signal = options?.signal;
      if (signal?.aborted) {
        throw createAbortError(signal);
      }
      const method = options?.method ?? 'GET';
      const ipcPromise = desktop.request(path, method, options?.body);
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
