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
  conversations: () => ['conversation-list'] as const,
  conversation: (id: string) => ['conversation', id] as const,
  conversationDraft: (id: string) => ['draft', id] as const,
  referencePaths: (id: string, current: unknown, prefix: string | undefined) =>
    ['referencePaths', id, current, prefix] as const,
  inspectTask: (taskId: string | undefined, seq?: number) =>
    seq === undefined
      ? (['inspect-task', taskId] as const)
      : (['inspect-task', taskId, seq] as const),
  inspectDiff: (
    taskId: string | undefined,
    candidateId: string | undefined,
    current: boolean,
  ) => ['inspect-diff', taskId, candidateId, current] as const,
  validationOutput: (
    taskId: string | undefined,
    attemptId: string | undefined,
  ) => ['validation', taskId, attemptId] as const,
};
