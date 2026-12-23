import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  queryKeys,
  type HostClient,
  type TaskCacheCoordinator,
} from '../../api/index.js';

export function useOverviewQuery(client: HostClient) {
  return useQuery({
    queryKey: queryKeys.overview(),
    queryFn: ({ signal }) => client.getOverview(signal),
  });
}

export function useTaskDetailQuery(
  client: HostClient,
  coordinator: TaskCacheCoordinator,
  taskId: string | null,
) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: taskId ? queryKeys.task(taskId) : (['task', null] as const),
    enabled: Boolean(taskId),
    queryFn: ({ signal }) => {
      if (!taskId) {
        throw new Error('taskId is required');
      }
      return coordinator.fetchTask(queryClient, client, taskId, signal);
    },
  });
}
