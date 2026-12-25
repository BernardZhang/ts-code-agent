import { randomUUID } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCandidateGit } from '@ts-code-agent/code-agent';
import { snapshotDirectory } from './directory-snapshot.js';
import { createTaskHost } from './task-host.js';
import { TaskStateStore } from './task-state.js';
import { resolveWorkspace } from './workspace.js';
import {
  DirectAction,
  ActionKind,
  TurnItemKind,
  TurnIntent,
  TurnStatus,
  DirectCheckpointStatus,
  ExecutionMode,
  HostErrorCode,
} from './ui-contract.js';
import {
  applyDirectWrite,
  RootWriteLock,
  undoDirectCheckpoint,
} from './direct-delivery.js';

async function commitCandidateTree(
  gitRoot: string,
  parentCommit: string,
  edits: {
    add?: Record<string, string>;
    modify?: Record<string, string>;
    remove?: string[];
  },
): Promise<string> {
  const git = (args: string[], input?: string | Buffer) =>
    runCandidateGit(gitRoot, args, { maxBuffer: 2 * 1024 * 1024, input });
  await git(['read-tree', parentCommit]);
  for (const [path, content] of Object.entries({
    ...(edits.add ?? {}),
    ...(edits.modify ?? {}),
  })) {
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
  for (const path of edits.remove ?? []) {
    await git(['update-index', '--force-remove', path]);
  }
  return (await git(['write-tree'])).toString('utf8').trim();
}

describe('M2 Direct write-back, fs.link safety, and Undo', () => {
  it('applies add/modify/delete to workspace and cleanly undoes all changes including empty created dirs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agent-host-m2-undo-'));
    const stateDir = join(dir, 'state');
    const workDir = join(dir, 'work');
    await mkdir(stateDir, { recursive: true });
    await mkdir(workDir, { recursive: true });
    const realWorkDir = await realpath(workDir);
    await writeFile(
      join(realWorkDir, 'keep.txt'),
      'original content\n',
      'utf8',
    );
    await writeFile(join(realWorkDir, 'remove.txt'), 'to be deleted\n', 'utf8');

    const store = new TaskStateStore(join(stateDir, 'host.db'));
    const signal = new AbortController().signal;
    const snap = await snapshotDirectory(realWorkDir, stateDir, signal);
    const afterTree = await commitCandidateTree(snap.root, snap.parent, {
      add: { 'nested/game.html': '<h1>Tank Battle</h1>' },
      modify: { 'keep.txt': 'updated content\n' },
      remove: ['remove.txt'],
    });

    const taskId = `task-${randomUUID()}`;
    store.register(taskId, {
      root: snap.root,
      parent: snap.parent,
      expected: null,
      directory: snap.directory,
      snapshot: {
        revision: 0,
        candidateId: 'cand-1',
        tree: afterTree,
        reviewItemIds: ['nested/game.html', 'keep.txt', 'remove.txt'],
        reviewedItemIds: [],
        policyId: 'none',
        requiredCheckIds: [],
        verification: null,
        unresolvedConflict: false,
      },
    });

    try {
      const writeResult = await applyDirectWrite({
        store,
        taskId,
        operationId: randomUUID(),
        storeRoot: snap.root,
        target: snap.directory,
        beforeTree: snap.parent,
        afterTree,
        signal,
      });

      expect(writeResult.status).toBe(DirectCheckpointStatus.APPLIED);
      expect(await readFile(join(workDir, 'nested/game.html'), 'utf8')).toBe(
        '<h1>Tank Battle</h1>',
      );
      expect(await readFile(join(workDir, 'keep.txt'), 'utf8')).toBe(
        'updated content\n',
      );
      await expect(stat(join(workDir, 'remove.txt'))).rejects.toThrow();

      const undoResult = await undoDirectCheckpoint({
        store,
        checkpointId: writeResult.checkpointId,
        storeRoot: snap.root,
        target: snap.directory,
        signal,
      });

      expect(undoResult.status).toBe(DirectCheckpointStatus.UNDONE);
      expect(await readFile(join(workDir, 'keep.txt'), 'utf8')).toBe(
        'original content\n',
      );
      expect(await readFile(join(workDir, 'remove.txt'), 'utf8')).toBe(
        'to be deleted\n',
      );
      await expect(stat(join(workDir, 'nested/game.html'))).rejects.toThrow();
      await expect(stat(join(workDir, 'nested'))).rejects.toThrow();
    } finally {
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('refuses Undo and preserves user manual edits when a written file was modified externally', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agent-host-m2-conflict-'));
    const stateDir = join(dir, 'state');
    const workDir = join(dir, 'work');
    await mkdir(stateDir, { recursive: true });
    await mkdir(workDir, { recursive: true });
    const realWorkDir = await realpath(workDir);

    const store = new TaskStateStore(join(stateDir, 'host.db'));
    const signal = new AbortController().signal;
    const snap = await snapshotDirectory(realWorkDir, stateDir, signal);
    const afterTree = await commitCandidateTree(snap.root, snap.parent, {
      add: { 'index.html': '<script>speed=1</script>' },
    });

    const taskId = `task-${randomUUID()}`;
    store.register(taskId, {
      root: snap.root,
      parent: snap.parent,
      expected: null,
      directory: snap.directory,
      snapshot: {
        revision: 0,
        candidateId: 'cand-1',
        tree: afterTree,
        reviewItemIds: ['index.html'],
        reviewedItemIds: [],
        policyId: 'none',
        requiredCheckIds: [],
        verification: null,
        unresolvedConflict: false,
      },
    });

    try {
      const writeResult = await applyDirectWrite({
        store,
        taskId,
        operationId: randomUUID(),
        storeRoot: snap.root,
        target: snap.directory,
        beforeTree: snap.parent,
        afterTree,
        signal,
      });
      expect(writeResult.status).toBe(DirectCheckpointStatus.APPLIED);

      await writeFile(
        join(workDir, 'index.html'),
        '<script>speed=2 /* user edit */</script>',
        'utf8',
      );

      const undoResult = await undoDirectCheckpoint({
        store,
        checkpointId: writeResult.checkpointId,
        storeRoot: snap.root,
        target: snap.directory,
        signal,
      });

      expect(undoResult.status).toBe(DirectCheckpointStatus.CONFLICT);
      expect(undoResult.conflictPath).toBe('index.html');
      expect(await readFile(join(workDir, 'index.html'), 'utf8')).toBe(
        '<script>speed=2 /* user edit */</script>',
      );
    } finally {
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('RootWriteLock serializes overlapping and nested directory operations', async () => {
    const lock = new RootWriteLock();
    const order: string[] = [];

    const first = lock.run('/work/repo', async () => {
      order.push('start-1');
      await new Promise((r) => setTimeout(r, 30));
      order.push('end-1');
    });
    const second = lock.run('/work/repo/sub', async () => {
      order.push('start-2');
      order.push('end-2');
    });

    await Promise.all([first, second]);
    expect(order).toEqual(['start-1', 'end-1', 'start-2', 'end-2']);
  });

  it('end-to-end TaskHost DIRECT mode: create writes to disk, revise updates disk, undo restores previous state', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agent-host-m2-host-'));
    const stateDir = join(dir, 'state');
    const workDir = join(dir, 'work');
    await mkdir(stateDir, { recursive: true });
    await mkdir(workDir, { recursive: true });
    const realWorkDir = await realpath(workDir);
    await writeFile(join(realWorkDir, 'index.html'), '<h1>v0</h1>', 'utf8');

    let runCount = 0;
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
      (project) => async (_goal, signal, previous) => {
        runCount += 1;
        if (!previous) {
          const snap = await snapshotDirectory(
            project.workspace.path,
            stateDir,
            signal,
            project.workspace.identity,
          );
          const afterTree = await commitCandidateTree(snap.root, snap.parent, {
            modify: { 'index.html': '<h1>v1</h1>' },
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
                candidateId: `cand-${runCount}`,
                tree: afterTree,
                reviewItemIds: ['index.html'],
                reviewedItemIds: [],
                policyId: 'none',
                requiredCheckIds: [],
                verification: null,
                unresolvedConflict: false,
              },
            },
          };
        }
        const afterTree = await commitCandidateTree(
          previous.root,
          previous.snapshot.tree,
          {
            modify: { 'index.html': '<h1>v2</h1>' },
          },
        );
        return {
          taskId: `task-${randomUUID()}`,
          task: {
            ...previous,
            snapshot: {
              ...previous.snapshot,
              candidateId: `cand-${runCount}`,
              tree: afterTree,
            },
          },
        };
      },
    );

    try {
      const createdProj = await host.request(
        'POST',
        '/api/projects',
        'application/json',
        JSON.stringify({ name: 'Direct Demo', workspace: resolved.path }),
      );
      expect(createdProj.status).toBe(201);
      const project = JSON.parse(createdProj.body) as { id: string };

      const switchRes = await host.request(
        'POST',
        `/api/projects/${project.id}/execution`,
        'application/json',
        JSON.stringify({
          expectedConfigRevision: 0,
          executionMode: ExecutionMode.DIRECT,
        }),
      );
      expect(switchRes.status).toBe(200);

      const conversationId = randomUUID();
      const url = '/api/conversations/' + conversationId;
      const post = (path: string, data: object) =>
        host.request('POST', path, 'application/json', JSON.stringify(data));
      const created = await post('/api/conversations', {
        conversationId,
        projectId: project.id,
        workspaceIdentity: resolved.identity,
        executionMode: ExecutionMode.DIRECT,
        configRevision: 1,
      });
      expect(created.status, created.body).toBe(201);
      const send = await post(url + '/turns', {
        requestId: randomUUID(),
        text: 'v1',
        references: [],
        model: null,
        intent: TurnIntent.AUTO,
        expected: null,
      });
      expect(send.status).toBe(202);
      await expect
        .poll(() => host.ledger.snapshot(conversationId).conversation.active)
        .toBeNull();
      const first = host.ledger.snapshot(conversationId);
      const turn = first.turns[0]!;
      const write = turn.items.find(
        (entry) => entry.kind === TurnItemKind.WRITE,
      );
      expect(turn.status).toBe(TurnStatus.COMPLETED);
      expect(turn.items.map((item) => item.kind)).toEqual([
        TurnItemKind.USER,
        TurnItemKind.CHANGE,
        TurnItemKind.WRITE,
        TurnItemKind.VALIDATION,
      ]);
      if (write?.kind !== TurnItemKind.WRITE) {
        throw new Error('Missing evidence');
      }
      const action = {
        kind: ActionKind.UNDO,
        requestId: randomUUID(),
        sourceItemId: write.itemId,
        expected: first.conversation.current,
        checkpointId: write.data.checkpointId,
      };
      const undo = await post(
        url + '/turns/' + turn.turnId + '/actions',
        action,
      );
      expect(undo.status, undo.body).toBe(202);
      expect(
        await post(url + '/turns/' + turn.turnId + '/actions', action),
      ).toEqual(undo);
      await expect
        .poll(() => host.ledger.snapshot(conversationId).conversation.active)
        .toBeNull();
      expect(
        host.ledger.snapshot(conversationId).turns[1]?.items[0]?.kind,
      ).toBe(TurnItemKind.UNDO);
      expect(await readFile(join(realWorkDir, 'index.html'), 'utf8')).toBe(
        '<h1>v0</h1>',
      );

      // Create DIRECT task -> writes v1 directly to disk
      const createRes = await host.request(
        'POST',
        '/api/tasks',
        'application/json',
        JSON.stringify({
          goal: 'Update heading to v1',
          projectId: project.id,
          runRequestId: randomUUID(),
        }),
      );
      expect(createRes.status).toBe(201);
      const { taskId } = JSON.parse(createRes.body) as { taskId: string };
      expect(await readFile(join(realWorkDir, 'index.html'), 'utf8')).toBe(
        '<h1>v1</h1>',
      );

      const detailRes = await host.request('GET', `/api/tasks/${taskId}`);
      expect(detailRes.status).toBe(200);
      const detail = JSON.parse(detailRes.body) as {
        executionMode: ExecutionMode;
        direct: {
          checkpointStatus: DirectCheckpointStatus;
          writtenPaths: string[];
          canUndo: boolean;
        };
      };
      expect(detail.executionMode).toBe(ExecutionMode.DIRECT);
      expect(detail.direct.checkpointStatus).toBe(
        DirectCheckpointStatus.APPLIED,
      );
      expect(detail.direct.writtenPaths).toEqual(['index.html']);
      expect(detail.direct.canUndo).toBe(true);

      // Revise DIRECT task -> writes v2 to disk
      const reviseRes = await host.request(
        'POST',
        `/api/tasks/${taskId}/revise`,
        'application/json',
        JSON.stringify({
          revision: 0,
          feedback: 'Update heading to v2',
          runRequestId: randomUUID(),
        }),
      );
      expect(reviseRes.status).toBe(201);
      expect(await readFile(join(realWorkDir, 'index.html'), 'utf8')).toBe(
        '<h1>v2</h1>',
      );

      // Undo latest checkpoint -> restores v1
      const undoRes = await host.request(
        'POST',
        `/api/tasks/${taskId}/direct`,
        'application/json',
        JSON.stringify({
          revision: 1,
          requestId: randomUUID(),
          action: DirectAction.UNDO,
        }),
      );
      expect(undoRes.status).toBe(200);
      expect(await readFile(join(realWorkDir, 'index.html'), 'utf8')).toBe(
        '<h1>v1</h1>',
      );

      // Revising after UNDO is refused with CHECKPOINT_CONFLICT
      const reviseAfterUndo = await host.request(
        'POST',
        `/api/tasks/${taskId}/revise`,
        'application/json',
        JSON.stringify({
          revision: 1,
          feedback: 'Should be rejected',
          runRequestId: randomUUID(),
        }),
      );
      expect(reviseAfterUndo.status).toBe(409);
      expect(JSON.parse(reviseAfterUndo.body).code).toBe(
        HostErrorCode.CHECKPOINT_CONFLICT,
      );
    } finally {
      await host.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
