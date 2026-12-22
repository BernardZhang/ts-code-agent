import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  type ReactNode,
} from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { useStore } from 'zustand';
import type { ActiveRun, ActivitySnapshot } from '../../../src/ui-contract.js';
import type { HostClient } from '../../api/host-client.js';
import type { TaskCacheCoordinator } from '../../api/task-cache.js';
import type { ActivityTransport } from '../../api/transports/transport.js';
import {
  createActivityController,
  type ActivityController,
} from './activity-controller.js';
import type { ConnectionStatus } from './activity-store.js';

const ActivityContext = createContext<ActivityController | null>(null);

export interface ActivityProviderProps {
  transport: ActivityTransport;
  client: Pick<HostClient, 'getOverview' | 'getTask' | 'cancelRun'>;
  queryClient: QueryClient;
  taskCache: TaskCacheCoordinator;
  getFocusedTaskId?: () => string | null;
  isFocusedTaskRunning?: () => boolean;
  children: ReactNode;
}

export function ActivityProvider({
  transport,
  client,
  queryClient,
  taskCache,
  getFocusedTaskId,
  isFocusedTaskRunning,
  children,
}: ActivityProviderProps) {
  const controller = useMemo(
    () =>
      createActivityController({
        transport,
        client,
        queryClient,
        taskCache,
        ...(getFocusedTaskId ? { getFocusedTaskId } : {}),
        ...(isFocusedTaskRunning ? { isFocusedTaskRunning } : {}),
      }),
    [
      transport,
      client,
      queryClient,
      taskCache,
      getFocusedTaskId,
      isFocusedTaskRunning,
    ],
  );

  useEffect(() => {
    controller.start();
    return () => {
      controller.stop();
    };
  }, [controller]);

  return (
    <ActivityContext.Provider value={controller}>
      {children}
    </ActivityContext.Provider>
  );
}

function useActivityController(): ActivityController {
  const controller = useContext(ActivityContext);
  if (!controller) {
    throw new Error('Activity hooks must be used inside ActivityProvider.');
  }
  return controller;
}

export function useActivityStatus(): {
  connectionStatus: ConnectionStatus;
  restarted: boolean;
} {
  const { store } = useActivityController();
  const connectionStatus = useStore(store, (state) => state.connectionStatus);
  const restarted = useStore(store, (state) => state.restarted);
  return { connectionStatus, restarted };
}

export function useActiveRun(
  requestId: string | null | undefined,
): ActiveRun | undefined {
  const { store } = useActivityController();
  return useStore(store, (state) =>
    requestId ? state.activeByRequestId[requestId] : undefined,
  );
}

export function useActivitySnapshot(): ActivitySnapshot | null {
  const { store } = useActivityController();
  return useStore(store, (state) => state.snapshot);
}

export function useCancelRun(): (runId: string) => Promise<void> {
  const controller = useActivityController();
  return controller.cancelRun;
}
