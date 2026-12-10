import {
  hashReviewPatch,
  readCandidateDiff,
  resolveCommitTree,
  sealCandidate,
} from '@ts-code-agent/code-agent';
import { snapshotDirectory } from './directory-snapshot.js';
import { TaskStateStore } from './task-state.js';
import { ChangeKind, type CandidateFiles } from './workspace-contract.js';
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createTaskHost } from './task-host.js';
import { resolveWorkspace } from './workspace.js';

it('previews only ordinary files in the active workspace and bounds text', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'agent-preview-'));
  const root = join(fixture, 'workspace');
  const state = join(root, 'state');
  await mkdir(state, { recursive: true });
  await writeFile(join(root, 'text file.txt'), 'a'.repeat(270000));
  await writeFile(join(root, 'binary'), Buffer.from([0, 1]));
  await writeFile(join(state, 'secret'), 'private');
  await symlink(join(state, 'secret'), join(root, 'linked'));
  const selected = await resolveWorkspace(root);
  const host = await createTaskHost(
    join(state, 'host.db'),
    undefined,
    undefined,
    undefined,
    () => selected,
  );
  try {
    const preview = (path: string, workspace = selected.path) =>
      host.request(
        'POST',
        '/api/workspace/preview',
        'application/json',
        JSON.stringify({ path, workspace }),
      );
    const text = await preview('text file.txt');
    expect(text.status).toBe(200);
    expect(JSON.parse(text.body)).toMatchObject({
      truncated: true,
      binary: false,
      text: 'a'.repeat(262144),
    });
    expect(JSON.parse((await preview('binary')).body)).toMatchObject({
      binary: true,
      text: '',
    });
    for (const path of [
      '../outside',
      'state/secret',
      'linked',
      '/etc/passwd',
    ]) {
      expect((await preview(path)).status).toBe(422);
    }
    expect((await preview('text file.txt', '/old-root')).status).toBe(409);
  } finally {
    await host.close();
    await rm(fixture, { recursive: true, force: true });
  }
});

it.each(['directory', 'git'])(
  'returns verified file ranges for a %s candidate',
  async (mode) => {
    const fixture = await mkdtemp(join(tmpdir(), 'agent-file-review-'));
    const root = await realpath(fixture);
    const source = join(root, 'source');
    const state = join(root, 'state');
    await mkdir(source);
    await mkdir(state);
    await writeFile(join(source, 'before with space.txt'), 'old\n');
    await writeFile(join(source, 'removed.bin'), Buffer.from([0, 0xff]));
    const signal = new AbortController().signal;
    try {
      const captured = await snapshotDirectory(source, state, signal);
      const base = await resolveCommitTree(captured.root, captured.parent);
      const { tree } = await sealCandidate(
        captured.root,
        base,
        'task-fixture',
        [
          { path: 'added.ts', content: 'export {};\n' },
          { path: 'before with space.txt', content: 'new\n' },
          { path: 'removed.bin', content: null },
        ],
      );
      const patch = await readCandidateDiff(captured.root, base, tree);
      const database = join(state, 'host.db');
      const tasks = new TaskStateStore(database);
      try {
        tasks.register('task-fixture', {
          root: captured.root,
          parent: captured.parent,
          expected: null,
          ...(mode === 'directory' ? { directory: captured.directory } : {}),
          snapshot: {
            candidateId: 'task-fixture',
            revision: 0,
            tree,
            patchDigest: hashReviewPatch(patch),
            reviewItemIds: [],
            reviewedItemIds: [],
            policyId: 'fixture',
            requiredCheckIds: [],
            verification: null,
            unresolvedConflict: false,
          },
        });
      } finally {
        tasks.close();
      }
      const host = await createTaskHost(database);
      try {
        const result = await host.request(
          'GET',
          '/api/tasks/task-fixture/files',
        );
        expect(result.status, result.body).toBe(200);
        const view: CandidateFiles = JSON.parse(result.body);
        expect(view.candidateId).toBe('task-fixture');
        expect(view.patch).toBe(patch);
        expect(view.files.map(({ path, kind }) => ({ path, kind }))).toEqual([
          { path: 'added.ts', kind: ChangeKind.ADD },
          { path: 'before with space.txt', kind: ChangeKind.MODIFY },
          { path: 'removed.bin', kind: ChangeKind.DELETE },
        ]);
        const lines = view.patch.split('\n');
        const ranges = view.files.map(({ start, end }) =>
          lines.slice(start, end).join('\n'),
        );
        expect(ranges[1]).toContain('+new');
        expect(ranges[1]).not.toContain('added.ts');
        expect(ranges[2]).toContain('Binary files');
      } finally {
        await host.close();
      }
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  },
);
