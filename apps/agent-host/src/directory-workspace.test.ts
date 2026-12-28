import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createDeliveryCommit,
  resolveCommitTree,
  sealCandidate,
} from '@ts-code-agent/code-agent';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { deliverDirectory } from './directory-delivery.js';
import { inWorkspaceParent, readWorkspaceFile } from './directory-path.js';
import { snapshotDirectory } from './directory-snapshot.js';
import {
  DeliveryIntentStore,
  IntentStatus,
  type DeliveryIntent,
} from './delivery-intents.js';
import { configuredTaskRunner } from './run-task.js';
import { createTaskHost } from './task-host.js';
import type { RegisteredTask } from './task-state.js';
import { resolveWorkspace, WorkspaceMode } from './workspace.js';

let temporary: string;
let path: string;
let state: string;
let database: string;

beforeEach(() => {
  temporary = realpathSync(
    mkdtempSync(join(tmpdir(), 'agent-directory-workspace-')),
  );
  path = join(temporary, 'workspace');
  state = join(temporary, 'private');
  database = join(state, 'host.db');
  mkdirSync(path);
  mkdirSync(state);
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(temporary, { recursive: true, force: true });
});

const signal = () => new AbortController().signal;

it('snapshots an empty directory, an uncommitted Git root, and only the selected repository subdirectory', async () => {
  const empty = await snapshotDirectory(path, state, signal());
  const listing = (root: string) =>
    execFileSync('git', ['-C', root, 'ls-tree', '-r', '--name-only', 'HEAD'], {
      encoding: 'utf8',
    });
  expect(listing(empty.root)).toBe('');
  expect(existsSync(join(path, '.git'))).toBe(false);
  execFileSync('git', ['init', '-q', path]);
  expect(await resolveWorkspace(path)).toMatchObject({
    path,
    mode: WorkspaceMode.DIRECTORY,
  });
  const selected = join(path, 'src');
  mkdirSync(selected);
  mkdirSync(join(selected, 'node_modules'));
  mkdirSync(join(selected, 'internal-state'));
  writeFileSync(join(path, 'outside.txt'), 'outside');
  writeFileSync(join(selected, 'file.txt'), 'content');
  writeFileSync(join(selected, 'node_modules', 'ignored.txt'), 'dependency');
  writeFileSync(join(selected, 'internal-state', 'secret.txt'), 'private');
  symlinkSync(join(path, 'outside.txt'), join(selected, 'linked.txt'));
  symlinkSync(path, join(selected, 'linked-directory'));
  execFileSync('git', [
    '-C',
    path,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.test',
    'commit',
    '--allow-empty',
    '-qm',
    'fixture',
  ]);
  expect((await resolveWorkspace(path)).mode).toBe(WorkspaceMode.GIT);
  expect(await resolveWorkspace(selected)).toMatchObject({
    path: selected,
    mode: WorkspaceMode.DIRECTORY,
  });
  const subdirectory = await snapshotDirectory(
    selected,
    join(selected, 'internal-state'),
    signal(),
  );
  expect(listing(subdirectory.root)).toBe('file.txt\n');
  expect(() =>
    readWorkspaceFile(subdirectory.directory, '../outside.txt'),
  ).toThrow();
  expect(() =>
    readWorkspaceFile(subdirectory.directory, 'linked-directory/outside.txt'),
  ).toThrow();
});

it('rejects a root replaced with a symlink while snapshot setup is underway', async () => {
  const outside = join(temporary, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'private.txt'), 'outside');
  const capture = snapshotDirectory(path, state, signal());
  renameSync(path, path + '-original');
  symlinkSync(outside, path);
  await expect(capture).rejects.toThrow('Workspace directory was replaced');
});

it('detects an ancestor replaced after being pinned for a relative write', async () => {
  const folder = join(path, 'nested');
  const outside = join(temporary, 'outside');
  mkdirSync(folder);
  mkdirSync(outside);
  const { directory } = await snapshotDirectory(path, state, signal());
  expect(() =>
    inWorkspaceParent(directory, 'nested/file.txt', (name, checkParent) => {
      renameSync(folder, folder + '-original');
      symlinkSync(outside, folder);
      checkParent();
      writeFileSync(name, 'candidate');
    }),
  ).toThrow();
  expect(existsSync(join(outside, 'file.txt'))).toBe(false);
  expect(existsSync(join(folder + '-original', 'file.txt'))).toBe(false);
});

async function prepareDelivery() {
  writeFileSync(join(path, 'modify.txt'), 'old');
  writeFileSync(join(path, 'delete.txt'), 'delete me');
  const captured = await snapshotDirectory(path, state, signal());
  const base = await resolveCommitTree(captured.root, captured.parent);
  const { tree } = await sealCandidate(captured.root, base, 'task-directory', [
    { path: 'modify.txt', content: 'new' },
    { path: 'delete.txt', content: null },
    { path: 'nested/add.txt', content: 'new file' },
  ]);
  const intent: DeliveryIntent = {
    taskId: 'task-directory',
    requestId: 'request-1',
    revision: 5,
    candidateId: 'task-directory',
    tree,
    policyId: 'fixture',
    attemptId: 'attempt-1',
    ref: 'refs/heads/agent/task-directory',
    expected: null,
    commit: await createDeliveryCommit(
      captured.root,
      tree,
      captured.parent,
      'Approved',
    ),
  };
  const task: RegisteredTask = {
    ...captured,
    expected: null,
    snapshot: {
      revision: 5,
      candidateId: intent.candidateId,
      tree,
      reviewItemIds: [],
      reviewedItemIds: [],
      requiredCheckIds: [],
      policyId: intent.policyId,
      verification: null,
      unresolvedConflict: false,
    },
  };
  return { intent, task };
}

it.each(['edit', 'new file', 'symlink', 'replaced root'])(
  'records a %s conflict before applying any file',
  async (kind) => {
    const { intent, task } = await prepareDelivery();
    const store = new DeliveryIntentStore(database);
    try {
      let conflict: string;
      if (kind === 'edit') {
        conflict = 'modify.txt';
        writeFileSync(join(path, conflict), 'external edit');
      } else if (kind === 'new file' || kind === 'symlink') {
        conflict = 'nested/add.txt';
        if (kind === 'new file') {
          mkdirSync(join(path, 'nested'));
          writeFileSync(join(path, conflict), 'external file');
        } else {
          symlinkSync(temporary, join(path, 'nested'));
        }
      } else {
        conflict = 'delete.txt';
        renameSync(path, path + '-original');
        mkdirSync(path);
        writeFileSync(join(path, 'delete.txt'), 'unrelated directory');
      }
      expect(
        await deliverDirectory(store, task, store.record(intent), true),
      ).toBe(IntentStatus.CONFLICT);
      expect(store.directoryConflict(intent)).toBe(conflict);
      expect(store.directoryWriteStarted(intent)).toBe(false);
      expect(existsSync(join(path, 'delete.txt'))).toBe(true);
      expect(existsSync(join(temporary, 'add.txt'))).toBe(false);
    } finally {
      store.close();
    }
  },
);

it('reconciles a partial write after restart and applies remaining files only on resume', async () => {
  const { intent, task } = await prepareDelivery();
  const store = new DeliveryIntentStore(database);
  const approved = store.record(intent);
  store.recordDirectoryFile(intent, 'delete.txt', false);
  rmSync(join(path, 'delete.txt'));
  store.close();

  const reopened = new DeliveryIntentStore(database);
  try {
    expect(await deliverDirectory(reopened, task, approved, false)).toBe(
      IntentStatus.PENDING,
    );
    expect(reopened.directoryFileProgress(intent, 'delete.txt').applied).toBe(
      true,
    );
    expect(readFileSync(join(path, 'modify.txt'), 'utf8')).toBe('old');
    expect(existsSync(join(path, 'nested'))).toBe(false);
    expect(await deliverDirectory(reopened, task, approved, true)).toBe(
      IntentStatus.PUBLISHED,
    );
    expect(readFileSync(join(path, 'modify.txt'), 'utf8')).toBe('new');
    expect(readFileSync(join(path, 'nested/add.txt'), 'utf8')).toBe('new file');
    expect(existsSync(join(path, '.git'))).toBe(false);
    writeFileSync(join(path, 'modify.txt'), 'edited after delivery');
    expect(await deliverDirectory(reopened, task, approved, true)).toBe(
      IntentStatus.PUBLISHED,
    );
    expect(readFileSync(join(path, 'modify.txt'), 'utf8')).toBe(
      'edited after delivery',
    );
  } finally {
    reopened.close();
  }
});

it.each([false, true])(
  'runs reviewed directory delivery (Git subdirectory: %s)',
  async (useSubdirectory) => {
    const root = path;
    let originalHead: string | undefined;
    if (useSubdirectory) {
      execFileSync('git', ['init', '-q', root]);
      writeFileSync(join(root, 'outside.txt'), 'outside');
      execFileSync('git', ['-C', root, 'add', 'outside.txt']);
      execFileSync('git', [
        '-C',
        root,
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.test',
        'commit',
        '-qm',
        'fixture',
      ]);
      originalHead = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], {
        encoding: 'utf8',
      });
      path = join(root, 'src');
      mkdirSync(path);
    }
    writeFileSync(join(path, 'file.txt'), 'base');
    let proposal = 0;
    let calls = 0;
    const modelInputs: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url, init?: RequestInit) => {
        modelInputs.push(String(init?.body));
        calls += 1;
        const tool_calls =
          calls % 2
            ? [
                {
                  function: {
                    name: 'propose_candidate_edits',
                    arguments: {
                      edits: [
                        {
                          path: 'file.txt',
                          content:
                            ++proposal === 1
                              ? 'wrong'
                              : proposal === 2 || proposal === 4
                                ? 'intermediate'
                                : 'fixed',
                        },
                      ],
                    },
                  },
                },
              ]
            : undefined;
        return Response.json({
          done: true,
          message: { role: 'assistant', content: '', tool_calls },
        });
      }),
    );
    let checks = 0;
    const host = await createTaskHost(
      database,
      configuredTaskRunner(state, {
        AGENT_UI_WORKSPACE: path,
      }),
      {
        policyId: 'fixture',
        async check() {
          return {
            exitCode: checks++ === 0 ? 1 : 0,
            elapsedMs: 1,
            output: 'fixture',
          };
        },
      },
    );
    const post = (url: string, body: unknown) =>
      host.request('POST', url, 'application/json', JSON.stringify(body));
    try {
      const created = await post('/api/tasks', { goal: 'Update file.txt' });
      expect(created.status, created.body).toBe(201);
      const url = '/api/tasks/' + JSON.parse(created.body).taskId;
      const read = async () =>
        JSON.parse((await host.request('GET', url)).body);
      const review = async () => {
        const { snapshot } = await read();
        const response = await post(url + '/review', {
          revision: snapshot.revision,
          item: snapshot.reviewItemIds[0],
        });
        expect(response.status, response.body).toBe(200);
      };
      const verify = async () => {
        const response = await post(url + '/verify', {
          revision: (await read()).snapshot.revision,
        });
        expect(response.status, response.body).toBe(200);
      };
      expect((await read()).workspace).toEqual({
        path,
        mode: WorkspaceMode.DIRECTORY,
      });
      const unreviewedRevision = (await read()).snapshot.revision;
      expect(
        await post(url + '/verify', {
          revision: unreviewedRevision,
          argv: ['unapproved-fixture-command'],
        }),
      ).toMatchObject({ status: 400 });
      expect(checks).toBe(0);
      expect(
        await post(url + '/approve', {
          revision: unreviewedRevision,
          requestId: 'bypass-review',
        }),
      ).toMatchObject({ status: 409 });
      expect(readFileSync(join(path, 'file.txt'), 'utf8')).toBe('base');
      await review();
      await verify();
      const revision = (await read()).snapshot.revision;
      expect(
        (await post(url + '/approve', { revision, requestId: 'failed' }))
          .status,
      ).toBe(409);
      expect(
        await post(url + '/revise', { revision, feedback: 'Fix file.txt' }),
      ).toMatchObject({ status: 201 });
      expect(
        modelInputs.some((input) => input.includes('上一版验证失败')),
      ).toBe(true);
      for (let i = 0; i < 2; i++) {
        expect(
          await post(url + '/revise', {
            revision: (await read()).snapshot.revision,
            feedback: 'Keep the fix',
          }),
        ).toMatchObject({ status: 201 });
      }
      const beforeRevision = calls;
      const fourth = await post(url + '/revise', {
        revision: (await read()).snapshot.revision,
        feedback: 'Finish the fourth revision',
      });
      expect(fourth.status, fourth.body).toBe(201);
      expect(calls).toBeGreaterThan(beforeRevision);
      const diff = await host.request('GET', url + '/diff');
      expect(diff.body).toContain('-base');
      expect(diff.body).toContain('+fixed');
      expect(readFileSync(join(path, 'file.txt'), 'utf8')).toBe('base');
      await review();
      await verify();
      const approval = {
        revision: (await read()).snapshot.revision,
        requestId: 'approved',
      };
      expect(await post(url + '/approve', approval)).toMatchObject({
        status: 200,
      });
      expect((await read()).delivery.status).toBe(IntentStatus.PUBLISHED);
      expect(
        await post(url + '/approve', { ...approval, requestId: 'duplicate' }),
      ).toMatchObject({ status: 200 });
      expect(readFileSync(join(path, 'file.txt'), 'utf8')).toBe('fixed');
      if (useSubdirectory) {
        expect(diff.body).not.toContain('outside.txt');
        expect(readFileSync(join(root, 'outside.txt'), 'utf8')).toBe('outside');
        expect(
          execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], {
            encoding: 'utf8',
          }),
        ).toBe(originalHead);
      }
    } finally {
      await host.close();
    }
  },
);
