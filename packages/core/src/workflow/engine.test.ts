import { expect, it, vi } from 'vitest';
import { TaskGraph, WorkflowEngine, WorkflowTaskStatus } from './engine.js';

it('orders dependencies, chooses a branch, and blocks descendants of failures', async () => {
  const unused = vi.fn(async () => undefined);
  const graph = new TaskGraph([
    { id: 'blocked', dependsOn: ['branch'], execute: unused },
    {
      id: 'branch',
      dependsOn: ['root'],
      execute: async () => {
        throw new Error('failed');
      },
    },
    { id: 'skipped', dependsOn: ['root'], when: () => false, execute: unused },
    { id: 'root', execute: async () => 42 },
    { id: 'independent', execute: async () => true },
  ]);
  const results = await new WorkflowEngine().run(graph);
  expect([...results.keys()]).toEqual([
    'root',
    'branch',
    'blocked',
    'skipped',
    'independent',
  ]);
  expect(results.get('blocked')).toEqual({
    status: WorkflowTaskStatus.BLOCKED,
    dependencies: ['branch'],
  });
  expect(results.get('skipped')?.status).toBe(WorkflowTaskStatus.SKIPPED);
  expect(results.get('independent')?.status).toBe(WorkflowTaskStatus.SUCCEEDED);
  expect(unused).not.toHaveBeenCalled();
});

it('rejects unknown dependencies and cycles before running', () => {
  const execute = async () => undefined;
  expect(() => new TaskGraph([{ id: 'a', dependsOn: ['b'], execute }])).toThrow(
    /Unknown/,
  );
  expect(() => new TaskGraph([{ id: 'a', dependsOn: ['a'], execute }])).toThrow(
    /cycle/,
  );
});

it('stops before starting the next task after cancellation', async () => {
  const controller = new AbortController();
  const unused = vi.fn(async () => undefined);
  const graph = new TaskGraph([
    { id: 'a', execute: async () => controller.abort(new Error('stop')) },
    { id: 'b', execute: unused },
  ]);
  await expect(
    new WorkflowEngine().run(graph, controller.signal),
  ).rejects.toThrow('stop');
  expect(unused).not.toHaveBeenCalled();
});

it('blocks a denied task and retries a separately approved task within its limit', async () => {
  const denied = vi.fn(async () => null);
  const keys: (string | undefined)[] = [];
  const transient = new Error('transient');
  const execution = vi.fn(
    async ({ idempotencyKey }: { idempotencyKey?: string }) => {
      keys.push(idempotencyKey);
      if (keys.length === 1) {
        throw transient;
      }
      return 'done';
    },
  );
  const graph = new TaskGraph([
    { id: 'denied', approve: async () => false, execute: denied },
    { id: 'dependent', dependsOn: ['denied'], execute: denied },
    {
      id: 'approved',
      approve: async () => true,
      retry: { maxAttempts: 2, canRetry: (error) => error === transient },
      execute: execution,
    },
  ]);
  const results = await new WorkflowEngine().run(graph, undefined, {
    graphKey: 'run-1',
    store: { load: async () => undefined, save: async () => undefined },
  });
  expect(denied).not.toHaveBeenCalled();
  expect(results.get('denied')?.status).toBe(WorkflowTaskStatus.DENIED);
  expect(results.get('dependent')?.status).toBe(WorkflowTaskStatus.BLOCKED);
  expect(results.get('approved')?.status).toBe(WorkflowTaskStatus.SUCCEEDED);
  expect(keys).toEqual(['["run-1","approved"]', '["run-1","approved"]']);
});
