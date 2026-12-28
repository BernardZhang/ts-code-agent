import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CreateProjectInput,
  UpdateProjectInput,
} from '../../../src/ui-contract.js';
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

export function useUpdateProjectMutation(client: HostClient) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      projectId,
      input,
    }: {
      projectId: string;
      input: UpdateProjectInput;
    }) => client.updateProject(projectId, input),
    retry: false,
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.projects() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.overview() }),
      ]);
    },
  });
}

export function useDeleteProjectMutation(client: HostClient) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (projectId: string) => client.deleteProject(projectId),
    retry: false,
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.projects() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.overview() }),
      ]);
    },
  });
}
