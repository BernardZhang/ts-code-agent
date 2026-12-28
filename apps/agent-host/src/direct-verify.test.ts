import { randomUUID } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCandidateGit } from '@ts-code-agent/code-agent';
import { snapshotDirectory } from './directory-snapshot.js';
import { createTaskHost } from './task-host.js';
import {
  ActionKind,
  TurnIntent,
  TurnItemKind,
  TurnStatus,
  DirectValidationStatus,
  ExecutionMode,
  GrantScope,
  ValidationChannel,
} from './ui-contract.js';
import { resolveWorkspace } from './workspace.js';

async function commitTree(
  gitRoot: string,
  parentCommit: string,
  files: Record<string, string>,
): Promise<string> {
  const git = (args: string[], input?: string | Buffer) =>
    runCandidateGit(gitRoot, args, { maxBuffer: 2 * 1024 * 1024, input });
  await git(['read-tree', parentCommit]);
  for (const [path, content] of Object.entries(files)) {
    const blob = (
      await git(['hash-object', '-w', '--stdin'], Buffer.from(content, 'utf8'))
    )
      .toString('utf8')
      .trim();
    await git([
      'update-index',
      '--add',
      '--cacheinfo',
      `100644,${blob},${path}`,
    ]);
  }
  return (await git(['write-tree'])).toString('utf8').trim();
}

describe('M3 Direct Validation, Authorization, and Auto-Repair', () => {
  it('auto-validates static HTML output and exposes entryPath without command authorization', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agent-m3-static-'));
    const stateDir = join(dir, 'state');
    const workDir = join(dir, 'work');
    await mkdir(stateDir, { recursive: true });
    await mkdir(workDir, { recursive: true });
    const realWorkDir = await realpath(workDir);
    const resolved = await resolveWorkspace(realWorkDir);

    const host = await createTaskHost(
      join(stateDir, 'host.db'),
      undefined,
      undefined,
      () => false,
      () => resolved,
      undefined,
      undefined,
      undefined,
      (project) => async (_goal, signal) => {
        const snap = await snapshotDirectory(
          project.workspace.path,
          stateDir,
          signal,
          project.workspace.identity,
        );
        const afterTree = await commitTree(snap.root, snap.parent, {
          'tank.html': '<!doctype html><canvas id="game"></canvas>',
        });
        return {
          taskId: `task-${randomUUID()}`,
          task: {
            root: snap.root,
            parent: snap.parent,
            expected: null,
            directory: snap.directory,
            snapshot: {
              revision: 0,
              candidateId: 'cand-1',
              tree: afterTree,
              reviewItemIds: ['tank.html'],
              reviewedItemIds: [],
              policyId: 'none',
              requiredCheckIds: [],
              verification: null,
              unresolvedConflict: false,
            },
          },
        };
      },
      {
        probeLocalSandbox: async () => ({ available: true }),
      },
    );

    try {
      const projRes = await host.request(
        'POST',
        '/api/projects',
        'application/json',
        JSON.stringify({ name: 'Static Game', workspace: resolved.path }),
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

      const createRes = await host.request(
        'POST',
        '/api/tasks',
        'application/json',
        JSON.stringify({
          goal: 'Create tank battle HTML',
          projectId: project.id,
          runRequestId: randomUUID(),
        }),
      );
      expect(createRes.status).toBe(201);
      const { taskId } = JSON.parse(createRes.body) as { taskId: string };

      const detailRes = await host.request('GET', `/api/tasks/${taskId}`);
      const detail = JSON.parse(detailRes.body) as {
        direct: {
          validationChannel: ValidationChannel;
          validationStatus: DirectValidationStatus;
          validationSummary: string;
          entryPath: string | null;
          pendingChallenge: unknown;
        };
      };
      expect(detail.direct.validationChannel).toBe(ValidationChannel.STATIC);
      expect(detail.direct.validationStatus).toBe(
        DirectValidationStatus.PASSED,
      );
      expect(detail.direct.entryPath).toBe('tank.html');
      expect(detail.direct.validationSummary).toContain('tank.html');
      expect(detail.direct.pendingChallenge).toBeNull();
    } finally {
      await host.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('requires authorization for LOCAL_SANDBOX, remembers PROJECT grant, and runs bounded auto-repair on code failure', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agent-m3-repair-'));
    const stateDir = join(dir, 'state');
    const workDir = join(dir, 'work');
    await mkdir(stateDir, { recursive: true });
    await mkdir(workDir, { recursive: true });
    const realWorkDir = await realpath(workDir);
    await writeFile(
      join(realWorkDir, 'package.json'),
      JSON.stringify({
        name: 'calc',
        scripts: { test: 'node test.js' },
      }),
      'utf8',
    );
    await writeFile(join(realWorkDir, 'sum.js'), 'exports.sum = () => 0;\n');
    const resolved = await resolveWorkspace(realWorkDir);

    let modelCalls = 0;
    let sandboxCalls = 0;

    const host = await createTaskHost(
      join(stateDir, 'host.db'),
      undefined,
      undefined,
      () => false,
      () => resolved,
      undefined,
      undefined,
      undefined,
      (project) => async (_goal, signal, previous) => {
        modelCalls += 1;
        if (!previous) {
          const snap = await snapshotDirectory(
            project.workspace.path,
            stateDir,
            signal,
            project.workspace.identity,
          );
          const afterTree = await commitTree(snap.root, snap.parent, {
            'sum.js': 'exports.sum = (a, b) => a - b; // bug\n',
          });
          return {
            taskId: `task-${randomUUID()}`,
            task: {
              root: snap.root,
              parent: snap.parent,
              expected: null,
              directory: snap.directory,
              snapshot: {
                revision: 0,
                candidateId: `cand-${modelCalls}`,
                tree: afterTree,
                reviewItemIds: ['sum.js'],
                reviewedItemIds: [],
                policyId: 'none',
                requiredCheckIds: [],
                verification: null,
                unresolvedConflict: false,
              },
            },
          };
        }
        const afterTree = await commitTree(
          previous.root,
          previous.snapshot.tree,
          {
            'sum.js': 'exports.sum = (a, b) => a + b; // fixed\n',
          },
        );
        return {
          taskId: `task-${randomUUID()}`,
          task: {
            ...previous,
            snapshot: {
              ...previous.snapshot,
              candidateId: `cand-${modelCalls}`,
              tree: afterTree,
            },
          },
        };
      },
      {
        probeLocalSandbox: async () => ({ available: true }),
        runLocalSandbox: async () => {
          sandboxCalls += 1;
          if (sandboxCalls === 1) {
            return {
              exitCode: 1,
              elapsedMs: 12,
              output: 'AssertionError: expected 3, got -1',
              truncated: false,
              timedOut: false,
              cancelled: false,
              workspaceDrifted: false,
              isEnvironmentError: false,
            };
          }
          return {
            exitCode: 0,
            elapsedMs: 10,
            output: 'All tests passed',
            truncated: false,
            timedOut: false,
            cancelled: false,
            workspaceDrifted: false,
            isEnvironmentError: false,
          };
        },
      },
    );

    try {
      const projRes = await host.request(
        'POST',
        '/api/projects',
        'application/json',
        JSON.stringify({ name: 'Calc', workspace: resolved.path }),
      );
      const project = JSON.parse(projRes.body) as { id: string };

      // Verify GET /execution detects package.json test script
      const getExec = await host.request(
        'GET',
        `/api/projects/${project.id}/execution`,
      );
      const execBody = JSON.parse(getExec.body) as {
        detectedOptions: { argv?: string[] }[];
        capabilities: { localSandboxAvailable: boolean };
      };
      expect(execBody.capabilities.localSandboxAvailable).toBe(true);
      expect(execBody.detectedOptions[0]?.argv).toEqual(['npm', 'run', 'test']);

      // Configure DIRECT mode + LOCAL_SANDBOX preset
      await host.request(
        'POST',
        `/api/projects/${project.id}/execution`,
        'application/json',
        JSON.stringify({
          expectedConfigRevision: 0,
          executionMode: ExecutionMode.DIRECT,
          maxRepairs: 1,
          preset: {
            channel: ValidationChannel.LOCAL_SANDBOX,
            argv: ['npm', 'run', 'test'],
          },
        }),
      );

      const conversationId = randomUUID();
      const url = '/api/conversations/' + conversationId;
      const post = (path: string, data: object) =>
        host.request('POST', path, 'application/json', JSON.stringify(data));
      expect(
        (
          await post('/api/conversations', {
            conversationId,
            projectId: project.id,
            workspaceIdentity: resolved.identity,
            executionMode: ExecutionMode.DIRECT,
            configRevision: 1,
          })
        ).status,
      ).toBe(201);
      const createRes = await post(url + '/turns', {
        requestId: randomUUID(),
        text: 'Implement sum(a, b)',
        references: [],
        model: null,
        intent: TurnIntent.AUTO,
        expected: null,
      });
      expect(createRes.status).toBe(202);
      await expect
        .poll(
          () =>
            host.ledger.snapshot(conversationId).conversation.active?.status,
        )
        .toBe(TurnStatus.WAITING_AUTHORIZATION);
      const first = host.ledger.snapshot(conversationId);
      const taskId = first.conversation.current!.taskId;
      const turn = first.turns[0]!;
      const authorization = turn.items.find(
        (item) => item.kind === TurnItemKind.AUTHORIZATION,
      )!;
      expect(sandboxCalls).toBe(0);

      const awaitingRes = await host.request('GET', `/api/tasks/${taskId}`);
      const awaiting = JSON.parse(awaitingRes.body) as {
        direct: {
          validationStatus: DirectValidationStatus;
          pendingChallenge: {
            challengeId: string;
            scriptPreview?: string;
          } | null;
        };
      };
      expect(awaiting.direct.validationStatus).toBe(
        DirectValidationStatus.AWAITING_AUTHORIZATION,
      );
      expect(awaiting.direct.pendingChallenge?.scriptPreview).toBe(
        'node test.js',
      );

      // Authorize with GrantScope.PROJECT -> fails once -> auto-repairs -> passes!
      const action = {
        kind: ActionKind.AUTHORIZE,
        sourceItemId: authorization.itemId,
        expected: first.conversation.current,
        requestId: randomUUID(),
        challengeId: awaiting.direct.pendingChallenge!.challengeId,
        scope: GrantScope.PROJECT,
      };
      const authRes = await post(
        url + '/turns/' + turn.turnId + '/actions',
        action,
      );
      expect(authRes.status, authRes.body).toBe(202);
      expect(
        await post(url + '/turns/' + turn.turnId + '/actions', action),
      ).toEqual(authRes);
      await expect
        .poll(() => host.ledger.snapshot(conversationId).conversation.active)
        .toBeNull();
      expect(sandboxCalls).toBe(2);
      expect(modelCalls).toBe(2);
      expect(await readFile(join(realWorkDir, 'sum.js'), 'utf8')).toContain(
        'a + b',
      );

      const passedRes = await host.request('GET', `/api/tasks/${taskId}`);
      const passed = JSON.parse(passedRes.body) as {
        direct: {
          validationStatus: DirectValidationStatus;
          remainingRepairs: number;
        };
      };
      expect(passed.direct.validationStatus).toBe(
        DirectValidationStatus.PASSED,
      );
      expect(passed.direct.remainingRepairs).toBe(0);

      // Project grant is now remembered
      const execAfter = JSON.parse(
        (await host.request('GET', `/api/projects/${project.id}/execution`))
          .body,
      ) as { grantSummary: { argv: string[] } | null };
      expect(execAfter.grantSummary?.argv).toEqual(['npm', 'run', 'test']);
      const completed = host.ledger.snapshot(conversationId);
      const write = completed.turns[0]!.items.filter(
        (item) => item.kind === TurnItemKind.WRITE,
      ).at(-1);
      if (write?.kind !== TurnItemKind.WRITE) {
        throw new Error('Missing repair checkpoint');
      }
      const undo = await post(url + '/turns/' + turn.turnId + '/actions', {
        kind: ActionKind.UNDO,
        requestId: randomUUID(),
        sourceItemId: write.itemId,
        expected: completed.conversation.current,
        checkpointId: write.data.checkpointId,
      });
      expect(undo.status, undo.body).toBe(202);
      await expect
        .poll(() => host.ledger.snapshot(conversationId).conversation.active)
        .toBeNull();
      expect(await readFile(join(realWorkDir, 'sum.js'), 'utf8')).toBe(
        'exports.sum = () => 0;\n',
      );
      expect(
        host.ledger.snapshot(conversationId).turns[1]?.items[0]?.data,
      ).toMatchObject({
        checkpointIds: expect.arrayContaining([write.data.checkpointId]),
      });
      expect(
        completed.turns[0]!.items.filter(
          (item) => item.kind === TurnItemKind.VALIDATION,
        ).map((item) => item.data),
      ).toMatchObject([{ exitCode: 1 }, { exitCode: 0 }]);
    } finally {
      await host.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
