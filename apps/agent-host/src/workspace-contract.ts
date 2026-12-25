export enum WorkspaceMode {
  DIRECTORY = 'directory',
  GIT = 'git',
}

export interface Workspace {
  path: string;
  mode: WorkspaceMode;
}

export enum ChangeKind {
  ADD = 'add',
  MODIFY = 'modify',
  DELETE = 'delete',
}

export enum WorkspaceEntryKind {
  DIRECTORY = 'directory',
  FILE = 'file',
}

export interface WorkspaceEntry {
  path: string;
  kind: WorkspaceEntryKind;
}

export interface WorkspaceFiles {
  root: string;
  entries: WorkspaceEntry[];
  partial: boolean;
}

export interface ReviewFile {
  path: string;
  kind: ChangeKind;
  start: number;
  end: number;
}

export interface CandidateFiles {
  patchDigest?: string | undefined;
  reviewDetails?:
    | { id: string; path: string; line: number; header: string | null }[]
    | undefined;
  candidateId: string;
  patch: string;
  files: ReviewFile[];
}

export interface FilePreview {
  path: string;
  size: number;
  text: string;
  binary: boolean;
  truncated: boolean;
}

export interface TaskReplyContext {
  prompt: string;
  reply: string;
}

export const TASK_REPLY_CONTEXT_LIMIT = 512;
export const HOST_REQUEST_BODY_LIMIT = 32 * 1024;

export interface ModelCatalog {
  models: string[];
  defaultModel: string | null;
}

export interface ProjectSummary {
  id: string;
  name: string;
  workspace: Workspace;
}
