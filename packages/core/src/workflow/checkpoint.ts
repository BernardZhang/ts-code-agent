import type { WorkflowTaskResult } from './engine.js';

export const WORKFLOW_CHECKPOINT_VERSION = 1;

export interface WorkflowCheckpoint {
  version: typeof WORKFLOW_CHECKPOINT_VERSION;
  graphKey: string;
  entries: [string, WorkflowTaskResult][];
  runningTask?: string;
}

export interface CheckpointStore {
  load(): Promise<WorkflowCheckpoint | undefined>;
  save(checkpoint: WorkflowCheckpoint): Promise<void>;
}

export interface WorkflowRecovery {
  /** Change this key whenever task definitions or workflow inputs change. */
  graphKey: string;
  store: CheckpointStore;
  /** Return a settled outcome only when it can be confirmed externally. */
  reconcile?: (
    taskId: string,
    idempotencyKey: string,
    signal: AbortSignal,
  ) => Promise<WorkflowTaskResult | undefined>;
}
