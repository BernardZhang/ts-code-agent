import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  TaskGraph,
  WorkflowEngine,
  WorkflowTaskStatus,
  WORKFLOW_CHECKPOINT_VERSION,
} from '@ts-code-agent/core';
import { FileCheckpointStore } from './file-store.js';

it('resumes a validated prefix without repeating completed tasks', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'workflow-'));
  try {
    const path = join(directory, 'checkpoint.json');
    const graphKey = 'example-v1';
    const first = vi.fn(async () => 42);
    const graph = new TaskGraph([
      { id: 'first', execute: first },
      {
        id: 'second',
        dependsOn: ['first'],
        execute: async ({ dependencies }) => dependencies.get('first'),
      },
    ]);
    await new FileCheckpointStore(path).save({
      version: WORKFLOW_CHECKPOINT_VERSION,
      graphKey,
      entries: [
        ['first', { status: WorkflowTaskStatus.SUCCEEDED, output: 42 }],
      ],
    });
    const recovery = { graphKey, store: new FileCheckpointStore(path) };
    const results = await new WorkflowEngine().run(graph, undefined, recovery);
    expect(first).not.toHaveBeenCalled();
    expect(results.get('second')?.status).toBe(WorkflowTaskStatus.SUCCEEDED);

    await recovery.store.save({
      version: WORKFLOW_CHECKPOINT_VERSION,
      graphKey,
      entries: [],
      runningTask: 'first',
    });
    await expect(
      new WorkflowEngine().run(graph, undefined, recovery),
    ).rejects.toThrow(/outcome is unknown/);
    expect(first).not.toHaveBeenCalled();

    const reconcile = vi.fn(async () => ({
      status: WorkflowTaskStatus.SUCCEEDED as const,
      output: 42,
    }));
    await new WorkflowEngine().run(graph, undefined, {
      ...recovery,
      reconcile,
    });
    expect(reconcile).toHaveBeenCalledWith(
      'first',
      '["example-v1","first"]',
      expect.any(AbortSignal),
    );
    expect(first).not.toHaveBeenCalled();
    expect((await recovery.store.load())?.runningTask).toBeUndefined();

    await writeFile(path, '{"version":');
    await expect(recovery.store.load()).rejects.toThrow(SyntaxError);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
