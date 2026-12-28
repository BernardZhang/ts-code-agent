import { useQuery } from '@tanstack/react-query';
import { queryKeys, type HostClient } from '../../api/index.js';

export function useModelsQuery(client: HostClient) {
  return useQuery({
    queryKey: queryKeys.models(),
    queryFn: ({ signal }) => client.getModels(signal),
  });
}
