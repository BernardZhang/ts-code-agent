import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  TaskGraph,
  WorkflowEngine,
  WorkflowTaskStatus,
} from '@ts-code-agent/core';
import { FileCheckpointStore } from './file-store.js';

it('reconciles a committed file operation after checkpoint settlement fails', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'workflow-effect-'));
  try {
    const receipt = join(dir, 'receipt');
    const path = join(dir, 'checkpoint.json');
    const graphKey = 'receipt-run-v1';
    const original = new FileCheckpointStore(path);
    const approve = vi.fn(async () => true);
    const execute = vi.fn(
      async ({ idempotencyKey }: { idempotencyKey?: string }) => {
        if (!idempotencyKey) {
          throw new Error('Missing operation key');
        }
        await writeFile(receipt, idempotencyKey, { flag: 'wx' });
        return idempotencyKey;
      },
    );
    const graph = new TaskGraph([{ id: 'write', approve, execute }]);
    await expect(
      new WorkflowEngine().run(graph, undefined, {
        graphKey,
        store: {
          load: () => original.load(),
          async save(checkpoint) {
            if (!checkpoint.runningTask) {
              throw new Error('Injected settlement failure');
            }
            await original.save(checkpoint);
          },
        },
      }),
    ).rejects.toThrow('Injected settlement failure');
    expect(await readFile(receipt, 'utf8')).toBe('["receipt-run-v1","write"]');
    expect((await original.load())?.runningTask).toBe('write');

    const store = new FileCheckpointStore(path);
    const result = await new WorkflowEngine().run(graph, undefined, {
      graphKey,
      store,
      async reconcile(_task, key) {
        const saved = await readFile(receipt, 'utf8');
        if (saved === key) {
          return { status: WorkflowTaskStatus.SUCCEEDED, output: saved };
        }
        return undefined;
      },
    });
    expect(result.get('write')?.status).toBe(WorkflowTaskStatus.SUCCEEDED);
    expect(approve).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(1);
    expect((await store.load())?.runningTask).toBeUndefined();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('recovers a real child process exit between the effect and checkpoint settlement', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'workflow-process-'));
  try {
    const path = join(dir, 'checkpoint.json');
    const receipt = join(dir, 'receipt');
    const graphKey = 'process-fixture-v1';
    const script = `
      import { writeFileSync } from 'node:fs';
      import { TaskGraph, WorkflowEngine } from '@ts-code-agent/core';
      import { FileCheckpointStore } from ${JSON.stringify(new URL('./file-store.ts', import.meta.url).href)};
      const [path, receipt, graphKey] = process.argv.slice(1);
      await new WorkflowEngine().run(new TaskGraph([{
        id: 'write',
        async execute({ idempotencyKey }) {
          writeFileSync(receipt, idempotencyKey, { flag: 'wx' });
          process.kill(process.pid, 'SIGKILL');
        },
      }]), undefined, { graphKey, store: new FileCheckpointStore(path) });
    `;
    const child = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '-e',
        script,
        path,
        receipt,
        graphKey,
      ],
      {
        cwd: new URL('../../', import.meta.url),
        encoding: 'utf8',
        timeout: 5000,
      },
    );
    expect(child.signal, child.stderr).toBe('SIGKILL');
    const store = new FileCheckpointStore(path);
    expect((await store.load())?.runningTask).toBe('write');

    const write = vi.fn(async () => 'unexpected replay');
    const results = await new WorkflowEngine().run(
      new TaskGraph([{ id: 'write', execute: write }]),
      undefined,
      {
        graphKey,
        store,
        async reconcile(_task, key) {
          const content = await readFile(receipt, 'utf8');
          if (content === key) {
            return { status: WorkflowTaskStatus.SUCCEEDED, output: content };
          }
          return undefined;
        },
      },
    );
    expect(write).not.toHaveBeenCalled();
    expect(results.get('write')?.status).toBe(WorkflowTaskStatus.SUCCEEDED);
    expect((await store.load())?.runningTask).toBeUndefined();
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});
