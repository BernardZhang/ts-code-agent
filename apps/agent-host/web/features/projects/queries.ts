import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CreateProjectInput } from '../../../src/ui-contract.js';
import { queryKeys, type HostClient } from '../../api/index.js';

export function useProjectsQuery(client: HostClient) {
  return useQuery({
    queryKey: queryKeys.projects(),
    queryFn: ({ signal }) => client.listProjects(signal),
  });
}

export function useCreateProjectMutation(client: HostClient) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateProjectInput) => client.createProject(input),
    retry: false,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.projects() });
    },
  });
}
