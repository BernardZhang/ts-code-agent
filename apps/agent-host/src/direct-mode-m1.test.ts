import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTaskHost } from './task-host.js';
import { resolveWorkspace } from './workspace.js';
import {
  DirectAction,
  ExecutionMode,
  HostErrorCode,
  ValidationChannel,
} from './ui-contract.js';
import type { RunTask } from './run-task.js';

function createStubRunner(root: string): RunTask {
  return async () => {
    const taskId = `task-${randomUUID()}`;
    const candidateId = `cand-${randomUUID()}`;
    return {
      taskId,
      task: {
        root,
        parent: '0000000000000000000000000000000000000000',
        expected: null,
        snapshot: {
          candidateId,
          revision: 0,
          tree: '1111111111111111111111111111111111111111',
          reviewItemIds: ['index.html'],
          reviewedItemIds: [],
          policyId: 'none',
          requiredCheckIds: [],
          verification: null,
          unresolvedConflict: false,
        },
      },
    };
  };
}

describe('M1 Dual-mode locking, project execution config, and compatibility', () => {
  it('defaults projects to isolated_review, updates execution settings with configRevision CAS, and enforces argv limit', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agent-host-m1-config-'));
    const stateDir = join(dir, 'state');
    const repoDir = join(dir, 'repo');
    const subDir = join(repoDir, 'sub');
    await mkdir(stateDir, { recursive: true });
    await mkdir(subDir, { recursive: true });
    await writeFile(join(repoDir, 'index.html'), '<h1>hi</h1>', 'utf8');

    const resolved = await resolveWorkspace(repoDir);
    const host = await createTaskHost(
      join(stateDir, 'host.db'),
      undefined,
      undefined,
      () => false,
      () => resolved,
    );

    try {
      const createRes = await host.request(
        'POST',
        '/api/projects',
        'application/json',
        JSON.stringify({ name: 'Demos', workspace: resolved.path }),
      );
      expect(createRes.status).toBe(201);
      const project = JSON.parse(createRes.body) as { id: string };

      const getExecRes = await host.request(
        'GET',
        `/api/projects/${project.id}/execution`,
      );
      expect(getExecRes.status).toBe(200);
      const initial = JSON.parse(getExecRes.body) as {
        executionMode: ExecutionMode;
        configRevision: number;
        maxRepairs: number;
      };
      expect(initial.executionMode).toBe(ExecutionMode.ISOLATED_REVIEW);
      expect(initial.configRevision).toBe(0);
      expect(initial.maxRepairs).toBe(1);

      const oversizedArgv = ['node', 'a'.repeat(2100)];
      const badArgvRes = await host.request(
        'POST',
        `/api/projects/${project.id}/execution`,
        'application/json',
        JSON.stringify({
          expectedConfigRevision: 0,
          executionMode: ExecutionMode.DIRECT,
          maxRepairs: 2,
          preset: {
            channel: ValidationChannel.LOCAL_SANDBOX,
            argv: oversizedArgv,
          },
        }),
      );
      expect(badArgvRes.status).toBe(400);

      const updateExecRes = await host.request(
        'POST',
        `/api/projects/${project.id}/execution`,
        'application/json',
        JSON.stringify({
          expectedConfigRevision: 0,
          executionMode: ExecutionMode.DIRECT,
          maxRepairs: 2,
          preset: {
            channel: ValidationChannel.STATIC,
            entryPath: 'index.html',
          },
        }),
      );
      expect(updateExecRes.status).toBe(200);
      const updated = JSON.parse(updateExecRes.body) as {
        executionMode: ExecutionMode;
        configRevision: number;
        maxRepairs: number;
      };
      expect(updated.executionMode).toBe(ExecutionMode.DIRECT);
      expect(updated.configRevision).toBe(1);
      expect(updated.maxRepairs).toBe(2);

      const staleRes = await host.request(
        'POST',
        `/api/projects/${project.id}/execution`,
        'application/json',
        JSON.stringify({
          expectedConfigRevision: 0,
          executionMode: ExecutionMode.ISOLATED_REVIEW,
        }),
      );
      expect(staleRes.status).toBe(409);
      expect(JSON.parse(staleRes.body)).toMatchObject({
        code: HostErrorCode.STALE_REVISION,
      });

      const renameRes = await host.request(
        'POST',
        `/api/projects/${project.id}/update`,
        'application/json',
        JSON.stringify({ name: 'DemosRenamed' }),
      );
      expect(renameRes.status).toBe(200);
      const afterRename = JSON.parse(
        (await host.request('GET', `/api/projects/${project.id}/execution`))
          .body,
      ) as { configRevision: number; preset: unknown };
      expect(afterRename.configRevision).toBe(1);
      expect(afterRename.preset).not.toBeNull();

      const rebindRes = await host.request(
        'POST',
        `/api/projects/${project.id}/update`,
        'application/json',
        JSON.stringify({
          name: 'DemosSub',
          workspace: resolved.path,
          folder: 'sub',
          expectedConfigRevision: 1,
        }),
      );
      expect(rebindRes.status).toBe(200);
      const afterRebind = JSON.parse(
        (await host.request('GET', `/api/projects/${project.id}/execution`))
          .body,
      ) as { configRevision: number; preset: unknown };
      expect(afterRebind.configRevision).toBe(2);
      expect(afterRebind.preset).toBeNull();
    } finally {
      await host.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('requires runRequestId in DIRECT mode and enforces strict cross-mode command rejection', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agent-host-m1-lock-'));
    const stateDir = join(dir, 'state');
    const repoDir = join(dir, 'repo');
    await mkdir(stateDir, { recursive: true });
    await mkdir(repoDir, { recursive: true });

    const resolved = await resolveWorkspace(repoDir);
    const stubRunner = createStubRunner(resolved.path);
    const host = await createTaskHost(
      join(stateDir, 'host.db'),
      stubRunner,
      undefined,
      () => true,
      () => resolved,
      undefined,
      undefined,
      undefined,
      () => stubRunner,
    );

    try {
      const projRes = await host.request(
        'POST',
        '/api/projects',
        'application/json',
        JSON.stringify({ name: 'DirectProj', workspace: resolved.path }),
      );
      const project = JSON.parse(projRes.body) as { id: string };

      await host.request(
        'POST',
        `/api/projects/${project.id}/execution`,
        'application/json',
        JSON.stringify({
          expectedConfigRevision: 0,
          executionMode: ExecutionMode.DIRECT,
        }),
      );

      const missingReqId = await host.request(
        'POST',
        '/api/tasks',
        'application/json',
        JSON.stringify({ goal: 'make game', projectId: project.id }),
      );
      expect(missingReqId.status).toBe(400);
      expect(JSON.parse(missingReqId.body)).toMatchObject({
        code: HostErrorCode.RUN_REQUEST_ID_REQUIRED,
      });

      const directTaskRes = await host.request(
        'POST',
        '/api/tasks',
        'application/json',
        JSON.stringify({
          goal: 'make game',
          projectId: project.id,
          runRequestId: randomUUID(),
        }),
      );
      expect(directTaskRes.status).toBe(201);
      const directTask = JSON.parse(directTaskRes.body) as { taskId: string };

      const directDetail = JSON.parse(
        (await host.request('GET', `/api/tasks/${directTask.taskId}`)).body,
      ) as { executionMode: ExecutionMode };
      expect(directDetail.executionMode).toBe(ExecutionMode.DIRECT);

      const forbiddenReview = await host.request(
        'POST',
        `/api/tasks/${directTask.taskId}/review`,
        'application/json',
        JSON.stringify({ revision: 0, item: 'index.html' }),
      );
      expect(forbiddenReview.status).toBe(409);
      expect(JSON.parse(forbiddenReview.body)).toMatchObject({
        code: HostErrorCode.EXECUTION_MODE_MISMATCH,
      });

      const isolatedTaskRes = await host.request(
        'POST',
        '/api/tasks',
        'application/json',
        JSON.stringify({ goal: 'isolated task' }),
      );
      expect(isolatedTaskRes.status).toBe(201);
      const isolatedTask = JSON.parse(isolatedTaskRes.body) as {
        taskId: string;
      };

      const forbiddenDirect = await host.request(
        'POST',
        `/api/tasks/${isolatedTask.taskId}/direct`,
        'application/json',
        JSON.stringify({
          action: DirectAction.UNDO,
          revision: 0,
          requestId: randomUUID(),
        }),
      );
      expect(forbiddenDirect.status).toBe(409);
      expect(JSON.parse(forbiddenDirect.body)).toMatchObject({
        code: HostErrorCode.EXECUTION_MODE_MISMATCH,
      });
    } finally {
      await host.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
