import type { QueryClient } from '@tanstack/react-query';
import {
  ActivityStatus,
  type ActivitySnapshot,
} from '../../../src/ui-contract.js';
import type { HostClient } from '../../api/host-client.js';
import { queryKeys } from '../../api/query-keys.js';
import type { TaskCacheCoordinator } from '../../api/task-cache.js';
import type { ActivityTransport } from '../../api/transports/transport.js';
import { createActivityStore, type ActivityStore } from './activity-store.js';

const TERMINAL_STATUSES = new Set<ActivityStatus>([
  ActivityStatus.COMPLETED,
  ActivityStatus.FAILED,
  ActivityStatus.CANCELLED,
  ActivityStatus.INTERRUPTED,
]);

export interface ActivityControllerOptions {
  transport: ActivityTransport;
  client: Pick<HostClient, 'getOverview' | 'getTask' | 'cancelRun'>;
  queryClient: QueryClient;
  taskCache: TaskCacheCoordinator;
  store?: ActivityStore;
  getFocusedTaskId?: () => string | null;
  isFocusedTaskRunning?: () => boolean;
}

export interface ActivityController {
  readonly store: ActivityStore;
  start(): void;
  stop(): void;
  cancelRun(runId: string): Promise<void>;
}

export function createActivityController(
  options: ActivityControllerOptions,
): ActivityController {
  const store = options.store ?? createActivityStore();
  let controller: AbortController | undefined;
  let unsubscribe: (() => void) | undefined;
  let generation = 0;
  let lastHostId: string | null = null;
  let lastSeq: number | null = null;
  let needsReconnectSync = false;
  let queue = Promise.resolve();

  async function syncAfterTransition(
    activeGeneration: number,
    signal: AbortSignal,
    syncProjects: boolean,
  ): Promise<void> {
    const overview = await options.client.getOverview(signal);
    if (signal.aborted || activeGeneration !== generation) {
      return;
    }
    options.queryClient.setQueryData(queryKeys.overview(), overview);
    if (syncProjects) {
      void options.queryClient.invalidateQueries({
        queryKey: queryKeys.projects(),
      });
    }
    const focusedTaskId = options.getFocusedTaskId?.() ?? null;
    if (focusedTaskId && !options.isFocusedTaskRunning?.()) {
      try {
        await options.taskCache.refreshTask(
          options.queryClient,
          options.client,
          focusedTaskId,
          signal,
        );
      } catch {
        // Task-level read errors are surfaced by the task query consumer.
      }
    }
  }

  function start(): void {
    stop();
    generation += 1;
    const activeGeneration = generation;
    const nextController = new AbortController();
    controller = nextController;

    const handleSnapshot = (snapshot: ActivitySnapshot) => {
      if (nextController.signal.aborted || activeGeneration !== generation) {
        return;
      }
      // Ignore strictly out-of-order snapshots from the same Host instance.
      if (
        lastHostId !== null &&
        lastHostId === snapshot.hostId &&
        lastSeq !== null &&
        snapshot.seq < lastSeq
      ) {
        return;
      }

      const previousHostId = lastHostId;
      const previousSeq = lastSeq;
      const hostRestarted =
        previousHostId !== null && previousHostId !== snapshot.hostId;
      const eventGap =
        previousHostId !== null &&
        previousHostId === snapshot.hostId &&
        previousSeq !== null &&
        (snapshot.events[0]?.seq ?? 0) > previousSeq + 1;
      const settled = snapshot.events.some(
        (event) =>
          TERMINAL_STATUSES.has(event.status) && event.seq > (previousSeq ?? 0),
      );
      const wasReconnecting = needsReconnectSync;

      lastHostId = snapshot.hostId;
      lastSeq = snapshot.seq;
      needsReconnectSync = false;

      if (hostRestarted) {
        options.taskCache.resetEpoch(options.queryClient);
      }

      store.getState().applySnapshot(snapshot, hostRestarted);

      if (hostRestarted || eventGap || settled || wasReconnecting) {
        const syncProjects = hostRestarted || wasReconnecting;
        queue = queue
          .then(() =>
            syncAfterTransition(
              activeGeneration,
              nextController.signal,
              syncProjects,
            ),
          )
          .catch((error: unknown) => {
            if (
              !nextController.signal.aborted &&
              activeGeneration === generation
            ) {
              needsReconnectSync = true;
              store.getState().markDisconnected(error);
            }
          });
      }
    };

    const handleDisconnect = (error: unknown) => {
      if (nextController.signal.aborted || activeGeneration !== generation) {
        return;
      }
      needsReconnectSync = true;
      store.getState().markDisconnected(error);
    };

    unsubscribe = options.transport.subscribe(
      {
        onSnapshot: handleSnapshot,
        onDisconnect: handleDisconnect,
      },
      nextController.signal,
    );
  }

  function stop(): void {
    generation += 1;
    controller?.abort();
    controller = undefined;
    unsubscribe?.();
    unsubscribe = undefined;
  }

  return {
    store,
    start,
    stop,
    cancelRun(runId: string) {
      return options.client.cancelRun(runId);
    },
  };
}
