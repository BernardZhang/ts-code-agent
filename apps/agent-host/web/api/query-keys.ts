export const queryKeys = {
  overview: () => ['overview'] as const,
  projects: () => ['projects'] as const,
  projectExecution: (projectId: string) =>
    ['projectExecution', projectId] as const,
  models: () => ['models'] as const,
  task: (taskId: string) => ['task', taskId] as const,
  candidateFiles: (taskId: string, candidateId: string) =>
    ['candidateFiles', taskId, candidateId] as const,
  history: (taskId: string) => ['history', taskId] as const,
  historicalDiff: (taskId: string, candidateId: string) =>
    ['historicalDiff', taskId, candidateId] as const,
  workspaceFiles: (workspacePath: string, projectId?: string) =>
    ['workspaceFiles', workspacePath, projectId ?? null] as const,
  preview: (
    workspacePath: string,
    projectId: string | undefined,
    path: string,
  ) => ['preview', workspacePath, projectId ?? null, path] as const,
};
