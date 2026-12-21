import {
  WORKFLOW_CHECKPOINT_VERSION,
  type WorkflowRecovery,
} from './checkpoint.js';

export enum WorkflowTaskStatus {
  SUCCEEDED = 'succeeded',
  FAILED = 'failed',
  SKIPPED = 'skipped',
  BLOCKED = 'blocked',
  DENIED = 'denied',
}

export type WorkflowTaskResult =
  | { status: WorkflowTaskStatus.SUCCEEDED; output: unknown }
  | { status: WorkflowTaskStatus.FAILED; error: string }
  | { status: WorkflowTaskStatus.SKIPPED | WorkflowTaskStatus.DENIED }
  | { status: WorkflowTaskStatus.BLOCKED; dependencies: string[] };

export interface WorkflowTaskContext {
  signal: AbortSignal;
  idempotencyKey?: string;
  dependencies: ReadonlyMap<string, WorkflowTaskResult>;
}

export interface WorkflowTask {
  id: string;
  dependsOn?: readonly string[];
  when?: (context: WorkflowTaskContext) => boolean;
  approve?: (context: WorkflowTaskContext) => Promise<boolean>;
  /** Retry only when the task can safely reuse its operation key. */
  retry?: { maxAttempts: number; canRetry: (error: unknown) => boolean };
  execute: (context: WorkflowTaskContext) => Promise<unknown>;
}

export class TaskGraph {
  readonly ordered: readonly Readonly<WorkflowTask>[];

  constructor(tasks: readonly WorkflowTask[]) {
    const indexed = new Map<string, Readonly<WorkflowTask>>();
    for (const task of tasks) {
      if (!task.id.trim() || indexed.has(task.id)) {
        throw new Error(`Invalid or duplicate workflow task ID: ${task.id}`);
      }
      if (
        task.retry &&
        (!Number.isSafeInteger(task.retry.maxAttempts) ||
          task.retry.maxAttempts < 1)
      ) {
        throw new RangeError(
          'Workflow maxAttempts must be a positive safe integer',
        );
      }
      const dependsOn = Object.freeze([...new Set(task.dependsOn)]);
      indexed.set(
        task.id,
        Object.freeze({
          ...task,
          dependsOn,
          ...(task.retry && { retry: Object.freeze({ ...task.retry }) }),
        }),
      );
    }
    const ordered: Readonly<WorkflowTask>[] = [];
    const visiting = new Set<string>();
    const visited = new Set<string>();
    function visit(id: string) {
      if (visited.has(id)) {
        return;
      }
      if (visiting.has(id)) {
        throw new Error(`Workflow dependency cycle at ${id}`);
      }
      const task = indexed.get(id);
      if (!task) {
        throw new Error(`Unknown workflow dependency: ${id}`);
      }
      visiting.add(id);
      for (const dependency of task.dependsOn ?? []) {
        visit(dependency);
      }
      visiting.delete(id);
      visited.add(id);
      ordered.push(task);
    }
    for (const id of indexed.keys()) {
      visit(id);
    }
    this.ordered = Object.freeze(ordered);
  }
}

export class WorkflowEngine {
  async run(
    graph: TaskGraph,
    signal = new AbortController().signal,
    recovery?: WorkflowRecovery,
  ): Promise<ReadonlyMap<string, WorkflowTaskResult>> {
    signal.throwIfAborted();
    const previous = await recovery?.store.load();
    let reconciled: WorkflowTaskResult | undefined;
    if (previous) {
      if (
        previous.graphKey !== recovery?.graphKey ||
        previous.entries.some(([id], index) => graph.ordered[index]?.id !== id)
      ) {
        throw new Error('Checkpoint does not match the workflow graph');
      }
      if (previous.runningTask !== undefined) {
        if (
          graph.ordered[previous.entries.length]?.id !== previous.runningTask
        ) {
          throw new Error(
            'Checkpoint running task does not match the workflow graph',
          );
        }
        reconciled = await recovery?.reconcile?.(
          previous.runningTask,
          JSON.stringify([previous.graphKey, previous.runningTask]),
          signal,
        );
        signal.throwIfAborted();
        if (!reconciled) {
          throw new Error(`Task outcome is unknown: ${previous.runningTask}`);
        }
      }
    }
    const results = new Map<string, WorkflowTaskResult>(previous?.entries);
    const save = async (runningTask?: string) => {
      if (!recovery) {
        return;
      }
      await recovery.store.save({
        version: WORKFLOW_CHECKPOINT_VERSION,
        graphKey: recovery.graphKey,
        entries: [...results],
        ...(runningTask === undefined ? {} : { runningTask }),
      });
    };
    if (previous?.runningTask !== undefined && reconciled) {
      results.set(previous.runningTask, reconciled);
      await save();
    }
    for (const task of graph.ordered) {
      signal.throwIfAborted();
      if (results.has(task.id)) {
        continue;
      }
      const dependencies = new Map<string, WorkflowTaskResult>();
      const blocked: string[] = [];
      for (const id of task.dependsOn ?? []) {
        const result = results.get(id);
        if (!result) {
          throw new Error(`Missing workflow result: ${id}`);
        }
        dependencies.set(id, result);
        if (
          result.status === WorkflowTaskStatus.FAILED ||
          result.status === WorkflowTaskStatus.BLOCKED ||
          result.status === WorkflowTaskStatus.DENIED
        ) {
          blocked.push(id);
        }
      }
      if (blocked.length) {
        results.set(task.id, {
          status: WorkflowTaskStatus.BLOCKED,
          dependencies: blocked,
        });
        await save();
        continue;
      }
      const context: WorkflowTaskContext = {
        signal,
        dependencies,
        ...(recovery && {
          idempotencyKey: JSON.stringify([recovery.graphKey, task.id]),
        }),
      };
      let executing = false;
      try {
        if (task.when && !task.when(context)) {
          results.set(task.id, { status: WorkflowTaskStatus.SKIPPED });
        } else if (task.approve && !(await task.approve(context))) {
          results.set(task.id, { status: WorkflowTaskStatus.DENIED });
        } else {
          signal.throwIfAborted();
          executing = true;
          await save(task.id);
          signal.throwIfAborted();
          executing = false;
          const output = await this.execute(task, context);
          results.set(task.id, {
            status: WorkflowTaskStatus.SUCCEEDED,
            output,
          });
        }
      } catch (error) {
        if (executing) {
          throw error;
        }
        signal.throwIfAborted();
        results.set(task.id, {
          status: WorkflowTaskStatus.FAILED,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      await save();
      signal.throwIfAborted();
    }
    return results;
  }
  private async execute(
    task: WorkflowTask,
    context: WorkflowTaskContext,
  ): Promise<unknown> {
    const { retry } = task;
    for (let attempt = 1; ; attempt++) {
      context.signal.throwIfAborted();
      try {
        return await task.execute(context);
      } catch (error) {
        context.signal.throwIfAborted();
        if (!retry || attempt >= retry.maxAttempts || !retry.canRetry(error)) {
          throw error;
        }
      }
    }
  }
}
