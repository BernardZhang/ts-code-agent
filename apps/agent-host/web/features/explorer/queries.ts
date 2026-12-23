import { useQuery } from '@tanstack/react-query';
import { queryKeys, type HostClient } from '../../api/index.js';

export function useWorkspaceFilesQuery(
  client: HostClient,
  workspacePath: string | null | undefined,
  projectId?: string | null,
) {
  const normalizedProjectId = projectId ?? undefined;
  return useQuery({
    queryKey: workspacePath
      ? queryKeys.workspaceFiles(workspacePath, normalizedProjectId)
      : (['workspaceFiles', null, null] as const),
    enabled: Boolean(workspacePath),
    queryFn: ({ signal }) =>
      client.getWorkspaceFiles(normalizedProjectId, signal),
  });
}

export function useCandidateFilesQuery(
  client: HostClient,
  taskId: string | null | undefined,
  candidateId: string | null | undefined,
) {
  return useQuery({
    queryKey:
      taskId && candidateId
        ? queryKeys.candidateFiles(taskId, candidateId)
        : (['candidateFiles', null, null] as const),
    enabled: Boolean(taskId && candidateId),
    queryFn: ({ signal }) => {
      if (!taskId) {
        throw new Error('taskId is required');
      }
      return client.getCandidateFiles(taskId, signal);
    },
  });
}

export function useFilePreviewQuery(
  client: HostClient,
  workspacePath: string | null | undefined,
  projectId: string | null | undefined,
  filePath: string | null | undefined,
  enabled = true,
) {
  const normalizedProjectId = projectId ?? undefined;
  return useQuery({
    queryKey:
      workspacePath && filePath
        ? queryKeys.preview(workspacePath, normalizedProjectId, filePath)
        : (['preview', null, null, null] as const),
    enabled: enabled && Boolean(workspacePath && filePath),
    queryFn: ({ signal }) => {
      if (!workspacePath || !filePath) {
        throw new Error('workspacePath and filePath are required');
      }
      return client.getPreview(
        {
          workspace: workspacePath,
          path: filePath,
          ...(normalizedProjectId ? { projectId: normalizedProjectId } : {}),
        },
        signal,
      );
    },
  });
}
