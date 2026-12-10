import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDeliveryCommit, sealCandidate } from '@ts-code-agent/code-agent';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  DeliveryIntentStore,
  IntentStatus,
  type DeliveryIntent,
} from './delivery-intents.js';
import {
  applyRecordedDelivery,
  reconcileRecordedDelivery,
} from './delivery-service.js';

let dir: string;
let root: string;
let dbPath: string;
let intent: DeliveryIntent;
let base: string;

function git(...args: string[]) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'agent-host-delivery-'));
  root = join(dir, 'repo');
  dbPath = join(dir, 'host.db');
  execFileSync('git', ['init', '-q', '-b', 'main', root]);
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.test');
  writeFileSync(join(root, 'file.txt'), 'base');
  git('add', 'file.txt');
  git('commit', '-qm', 'base');
  base = git('rev-parse', 'HEAD');
  const { tree } = await sealCandidate(
    root,
    git('rev-parse', 'HEAD^{tree}'),
    'task-1',
    [{ path: 'file.txt', content: 'candidate' }],
  );
  intent = {
    taskId: 'task-1',
    requestId: 'request-1',
    revision: 6,
    candidateId: 'task-1',
    tree,
    policyId: 'policy-3',
    attemptId: 'attempt-1',
    ref: 'refs/heads/agent/task-1',
    expected: null,
    commit: await createDeliveryCommit(root, tree, base, 'Complete task'),
  };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('writes a fresh approved intent and does not replay a duplicate request', async () => {
  const store = new DeliveryIntentStore(dbPath);
  try {
    expect(await applyRecordedDelivery(store, root, intent)).toBe(
      IntentStatus.PUBLISHED,
    );
    expect(git('rev-parse', intent.ref)).toBe(intent.commit);
    git('update-ref', intent.ref, base);
    expect(await applyRecordedDelivery(store, root, intent)).toBe(
      IntentStatus.PUBLISHED,
    );
    expect(git('rev-parse', intent.ref)).toBe(base);
  } finally {
    store.close();
  }
});

it('reopens an interrupted intent and observes the write without replaying it', async () => {
  const store = new DeliveryIntentStore(dbPath);
  store.record(intent);
  store.close();
  const reopened = new DeliveryIntentStore(dbPath);
  try {
    expect(await applyRecordedDelivery(reopened, root, intent)).toBe(
      IntentStatus.PENDING,
    );
    expect(git('for-each-ref', intent.ref)).toBe('');
    git('update-ref', intent.ref, intent.commit);
    expect(await reconcileRecordedDelivery(reopened, root, intent)).toBe(
      IntentStatus.PUBLISHED,
    );
    expect(reopened.pending()).toEqual([]);
  } finally {
    reopened.close();
  }
});

it('rejects an approval if the task changes before the intent is recorded', async () => {
  const { approveTaskDelivery } = await import('./approve-task-delivery.js');
  const store = new DeliveryIntentStore(dbPath);
  const snapshot = {
    revision: intent.revision,
    candidateId: intent.candidateId,
    tree: intent.tree,
    reviewItemIds: ['patch'],
    reviewedItemIds: ['patch'],
    policyId: intent.policyId,
    requiredCheckIds: ['tests'],
    verification: {
      candidateId: intent.candidateId,
      tree: intent.tree,
      policyId: intent.policyId,
      attemptId: intent.attemptId,
      running: false,
      passedCheckIds: ['tests'],
    },
    unresolvedConflict: false,
  };
  let revision = snapshot.revision;
  const readTask = () => ({
    root,
    parent: base,
    expected: null,
    snapshot: { ...snapshot, revision: revision++ },
  });
  try {
    await expect(
      approveTaskDelivery(store, readTask, {
        taskId: intent.taskId,
        requestId: intent.requestId,
        revision: intent.revision,
      }),
    ).rejects.toThrow(/staleRevision/);
    expect(store.pending()).toEqual([]);
    expect(git('for-each-ref', intent.ref)).toBe('');
    const request = {
      taskId: intent.taskId,
      requestId: intent.requestId,
      revision: intent.revision,
    };
    const readUnchangedTask = () => ({
      root,
      parent: base,
      expected: null,
      snapshot,
    });
    expect(await approveTaskDelivery(store, readUnchangedTask, request)).toBe(
      IntentStatus.PUBLISHED,
    );
    const stored = store.find(intent.taskId, intent.requestId);
    expect(stored?.attemptId).toBe(intent.attemptId);
    expect(git('rev-parse', intent.ref + '^{tree}')).toBe(intent.tree);
  } finally {
    store.close();
  }
});

it('recovers a pending intent using the persisted task workspace at startup', async () => {
  const { TaskStateStore } = await import('./task-state.js');
  const { recoverDeliveries } = await import('./recover-deliveries.js');
  const tasks = new TaskStateStore(dbPath);
  const store = new DeliveryIntentStore(dbPath);
  try {
    tasks.register(intent.taskId, {
      root,
      parent: base,
      expected: null,
      snapshot: {
        revision: 0,
        candidateId: intent.candidateId,
        tree: intent.tree,
        reviewItemIds: ['patch'],
        reviewedItemIds: ['patch'],
        policyId: intent.policyId,
        requiredCheckIds: ['tests'],
        verification: null,
        unresolvedConflict: false,
      },
    });
    store.claim({ ...intent, revision: 0 }, true);
    git('update-ref', intent.ref, intent.commit);
    await recoverDeliveries(store, tasks);
    expect(store.find(intent.taskId, intent.requestId)?.status).toBe(
      IntentStatus.PUBLISHED,
    );
    expect(store.pending()).toEqual([]);
  } finally {
    store.close();
    tasks.close();
  }
});

it('serves a real task and Git diff only after a same-origin one-time session exchange', async () => {
  const { TaskStateStore } = await import('./task-state.js');
  const { startAgentHost } = await import('./local-http.js');
  const tasks = new TaskStateStore(dbPath);
  tasks.register(intent.taskId, {
    root,
    parent: base,
    expected: null,
    snapshot: {
      revision: 0,
      candidateId: intent.candidateId,
      tree: intent.tree,
      reviewItemIds: ['patch'],
      reviewedItemIds: [],
      policyId: intent.policyId,
      requiredCheckIds: ['tests'],
      verification: null,
      unresolvedConflict: false,
    },
  });
  tasks.close();
  let login = '';
  const host = await startAgentHost(
    dbPath,
    undefined,
    undefined,
    undefined,
    undefined,
    (url) => {
      login = url;
    },
  );
  try {
    const { origin, bootstrapToken } = host;
    expect(login).toBe(origin + '/#key=' + bootstrapToken);
    const path = '/api/tasks/' + intent.taskId;
    expect((await fetch(origin + path)).status).toBe(401);
    const exchange = (requestOrigin: string) =>
      fetch(origin + '/api/session', {
        method: 'POST',
        headers: {
          Origin: requestOrigin,
          Authorization: 'Bearer ' + bootstrapToken,
        },
      });
    expect((await exchange('https://example.test')).status).toBe(403);
    const response = await exchange(origin);
    expect(response.status).toBe(204);
    const cookie = response.headers.get('set-cookie')!.split(';')[0]!;
    expect((await exchange(origin)).status).toBe(401);
    const nextToken = new URLSearchParams(new URL(login).hash.slice(1)).get(
      'key',
    );
    expect(nextToken).not.toBe(bootstrapToken);
    const second = await fetch(origin + '/api/session', {
      method: 'POST',
      headers: { Origin: origin, Authorization: 'Bearer ' + nextToken },
    });
    expect(second.status).toBe(204);
    const headers = { Cookie: cookie };
    expect(
      (await (await fetch(origin + path, { headers })).json()).snapshot.tree,
    ).toBe(intent.tree);
    expect(
      await (await fetch(origin + path + '/diff', { headers })).text(),
    ).toContain('+candidate');
    expect(
      (
        await fetch(origin + path + '/approve', {
          method: 'POST',
          headers: {
            ...headers,
            Origin: origin,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            revision: 0,
            requestId: 'approve-unreviewed',
          }),
        })
      ).status,
    ).toBe(409);
    expect(git('for-each-ref', intent.ref)).toBe('');
  } finally {
    await host.close();
  }
});

it('keeps a run visible after client disconnect and settles an explicit stop', async () => {
  const { startAgentHost } = await import('./local-http.js');
  const { ActivityStatus } = await import('./run-activity.js');
  const host = await startAgentHost(
    dbPath,
    undefined,
    async (_goal, signal, _previous, progress) => {
      progress?.('fixture tool finished');
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        });
      });
      throw new Error('Unreachable');
    },
  );
  const { origin, bootstrapToken } = host;
  const browser = new AbortController();
  try {
    const session = await fetch(origin + '/api/session', {
      method: 'POST',
      headers: { Origin: origin, Authorization: 'Bearer ' + bootstrapToken },
    });
    const cookie = session.headers.get('set-cookie')!.split(';')[0]!;
    const headers = {
      Cookie: cookie,
      Origin: origin,
      'Content-Type': 'application/json',
    };
    const run = fetch(origin + '/api/tasks', {
      method: 'POST',
      headers,
      body: '{"goal":"run fixture"}',
      signal: browser.signal,
    }).catch(() => undefined);
    const activity = async () =>
      (await fetch(origin + '/api/activity', { headers })).json();
    await expect.poll(async () => (await activity()).active.length).toBe(1);
    const snapshot = await activity();
    const id = snapshot.active[0].id;
    expect(snapshot.events).toContainEqual(
      expect.objectContaining({ label: 'fixture tool finished' }),
    );

    browser.abort();
    await run;
    expect((await activity()).active[0].id).toBe(id);
    expect(
      (
        await fetch(origin + '/api/activity/cancel', {
          method: 'POST',
          headers,
          body: JSON.stringify({ id }),
        })
      ).status,
    ).toBe(202);
    await expect
      .poll(async () => (await activity()).events.at(-1).status)
      .toBe(ActivityStatus.CANCELLED);
    const settled = await activity();
    expect(settled.active).toEqual([]);
    expect(settled.seq).toBeGreaterThan(snapshot.seq);
    expect(settled.hostId).toBe(snapshot.hostId);
  } finally {
    await host.close();
  }
});

it('pushes authenticated SSE snapshots and supplies a full snapshot on reconnection', async () => {
  const { startAgentHost } = await import('./local-http.js');
  const host = await startAgentHost(
    dbPath,
    undefined,
    async (_goal, signal) => {
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        });
      });
      throw new Error('Unreachable');
    },
  );
  const { origin, bootstrapToken } = host;
  const streamPath = origin + '/api/activity/stream';
  const controller = new AbortController();
  const nextPacket = async (
    reader: ReadableStreamDefaultReader<Uint8Array>,
  ) => {
    const decoder = new TextDecoder();
    let packet = '';
    while (!packet.includes('\n\n')) {
      const data = await reader.read();
      if (data.done) {
        throw new Error('SSE stream closed before sending a snapshot.');
      }
      packet += decoder.decode(data.value, { stream: true });
    }
    const id = /^id: (.+)$/mu.exec(packet)?.[1];
    const payload = /^data: (.+)$/mu.exec(packet)?.[1];
    if (!id || !payload) {
      throw new Error('Malformed activity snapshot.');
    }
    return { id, snapshot: JSON.parse(payload) };
  };
  try {
    expect((await fetch(streamPath)).status).toBe(401);
    const session = await fetch(origin + '/api/session', {
      method: 'POST',
      headers: { Origin: origin, Authorization: 'Bearer ' + bootstrapToken },
    });
    const headers = {
      Cookie: session.headers.get('set-cookie')!.split(';')[0]!,
      Origin: origin,
      'Content-Type': 'application/json',
    };
    const first = await fetch(streamPath, {
      headers,
      signal: controller.signal,
    });
    expect(first.headers.get('content-type')).toContain('text/event-stream');
    const reader = first.body!.getReader();
    const initial = await nextPacket(reader);
    expect(initial.snapshot.active).toEqual([]);
    const run = fetch(origin + '/api/tasks', {
      method: 'POST',
      headers,
      body: '{"goal":"keep running"}',
    });
    const active = await nextPacket(reader);
    expect(active.snapshot.active).toHaveLength(1);
    expect(active.snapshot.seq).toBeGreaterThan(initial.snapshot.seq);
    await reader.cancel();

    const resumed = await fetch(streamPath, {
      signal: controller.signal,
      headers: { ...headers, 'Last-Event-ID': initial.id },
    });
    const recovered = resumed.body!.getReader();
    expect(await nextPacket(recovered)).toEqual(active);
    const id = active.snapshot.active[0].id;
    await fetch(origin + '/api/activity/cancel', {
      method: 'POST',
      headers,
      body: JSON.stringify({ id }),
    });
    await run;
    await recovered.cancel();
  } finally {
    controller.abort();
    await host.close();
  }
});

it('retains the resource journal if Docker is unavailable during recovery', async () => {
  const { startAgentHost } = await import('./local-http.js');
  const { TaskStateStore } = await import('./task-state.js');
  const resource = {
    id: '32fa296f-c53f-469c-8c7a-426e8f7e17e7',
    socket: join(dir, 'missing.sock'),
  };
  const before = new TaskStateStore(dbPath);
  try {
    before.rememberValidationResource(resource.id, resource.socket);
  } finally {
    before.close();
  }

  const host = await startAgentHost(dbPath);
  try {
    const after = new TaskStateStore(dbPath);
    try {
      expect(after.validationResources()).toEqual([resource]);
    } finally {
      after.close();
    }
  } finally {
    await host.close();
  }
});

it('requires current verification policy and restores a published ref and commit after restart', async () => {
  const { createTaskHost } = await import('./task-host.js');
  const { TaskStateStore } = await import('./task-state.js');
  const tasks = new TaskStateStore(dbPath);
  const requiredCheck = 'isolated-validation';
  tasks.register(intent.taskId, {
    root,
    parent: base,
    expected: null,
    snapshot: {
      revision: 0,
      candidateId: intent.candidateId,
      tree: intent.tree,
      reviewItemIds: ['patch'],
      reviewedItemIds: ['patch'],
      policyId: 'old-policy',
      requiredCheckIds: [requiredCheck],
      unresolvedConflict: false,
      verification: {
        candidateId: intent.candidateId,
        tree: intent.tree,
        policyId: 'old-policy',
        attemptId: 'old-run',
        running: false,
        passedCheckIds: [requiredCheck],
      },
    },
  });
  tasks.close();

  const verifier = {
    policyId: 'current-policy',
    check: async () => ({ exitCode: 0, elapsedMs: 1, output: 'fixture' }),
  };
  const path = '/api/tasks/' + intent.taskId;
  const host = await createTaskHost(dbPath, undefined, verifier);
  let commit: string;
  try {
    const rejected = await host.request(
      'POST',
      path + '/approve',
      'application/json',
      '{"revision":0,"requestId":"outdated"}',
    );
    expect(JSON.parse(rejected.body)).toEqual({
      code: 'verificationPolicyChanged',
    });
    expect(git('for-each-ref', intent.ref)).toBe('');
    expect(
      (
        await host.request(
          'POST',
          path + '/verify',
          'application/json',
          '{"revision":0}',
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await host.request(
          'POST',
          path + '/approve',
          'application/json',
          '{"revision":2,"requestId":"approved"}',
        )
      ).status,
    ).toBe(200);
    commit = git('rev-parse', intent.ref);
  } finally {
    await host.close();
  }

  const restarted = await createTaskHost(dbPath);
  try {
    const result = await restarted.request('GET', path);
    expect(JSON.parse(result.body).delivery).toEqual({
      status: IntentStatus.PUBLISHED,
      ref: intent.ref,
      commit,
    });
    const repeated = await restarted.request(
      'POST',
      path + '/approve',
      'application/json',
      '{"revision":2,"requestId":"different"}',
    );
    expect(JSON.parse(repeated.body)).toEqual({ code: 'alreadyDelivered' });
    const replay = await restarted.request(
      'POST',
      path + '/approve',
      'application/json',
      '{"revision":2,"requestId":"approved"}',
    );
    expect(JSON.parse(replay.body)).toEqual({ status: IntentStatus.PUBLISHED });
    expect(git('rev-parse', intent.ref)).toBe(commit);
  } finally {
    await restarted.close();
  }
});

it.each([
  {
    action: 'resume-delivery',
    externalUpdate: false,
    expectedStatus: IntentStatus.PUBLISHED,
  },
  {
    action: 'resume-delivery',
    externalUpdate: true,
    expectedStatus: IntentStatus.CONFLICT,
  },
  {
    action: 'withdraw-delivery',
    externalUpdate: false,
    expectedStatus: IntentStatus.WITHDRAWN,
  },
  {
    action: 'withdraw-delivery',
    externalUpdate: true,
    expectedStatus: IntentStatus.CONFLICT,
  },
])(
  'resolves a pending delivery only after explicit confirmation ($expectedStatus)',
  async ({ action, externalUpdate, expectedStatus }) => {
    const { createTaskHost } = await import('./task-host.js');
    const { TaskStateStore } = await import('./task-state.js');
    const tasks = new TaskStateStore(dbPath);
    const store = new DeliveryIntentStore(dbPath);
    const saved = { ...intent, revision: 0 };
    try {
      tasks.register(intent.taskId, {
        root,
        parent: base,
        expected: null,
        snapshot: {
          revision: 0,
          candidateId: intent.candidateId,
          tree: intent.tree,
          reviewItemIds: ['patch'],
          reviewedItemIds: ['patch'],
          policyId: intent.policyId,
          requiredCheckIds: ['tests'],
          unresolvedConflict: false,
          verification: {
            candidateId: intent.candidateId,
            tree: intent.tree,
            policyId: intent.policyId,
            attemptId: intent.attemptId,
            running: false,
            passedCheckIds: ['tests'],
          },
        },
      });
      store.claim(saved, true);
    } finally {
      store.close();
      tasks.close();
    }

    const host = await createTaskHost(dbPath);
    try {
      const path = '/api/tasks/' + intent.taskId;
      expect(
        JSON.parse((await host.request('GET', path)).body).delivery.status,
      ).toBe(IntentStatus.PENDING);
      expect(git('for-each-ref', intent.ref)).toBe('');
      const stale = await host.request(
        'POST',
        path + '/' + action,
        'application/json',
        '{"revision":1}',
      );
      expect(stale.status).toBe(409);
      expect(git('for-each-ref', intent.ref)).toBe('');
      if (externalUpdate) {
        git('update-ref', intent.ref, base);
      }
      const resumed = await host.request(
        'POST',
        path + '/' + action,
        'application/json',
        '{"revision":0}',
      );
      expect(JSON.parse(resumed.body)).toEqual({ status: expectedStatus });
      if (expectedStatus === IntentStatus.WITHDRAWN) {
        expect(git('for-each-ref', intent.ref)).toBe('');
        expect(
          (
            await host.request(
              'POST',
              path + '/review',
              'application/json',
              '{"revision":0,"item":"patch"}',
            )
          ).status,
        ).toBe(200);
      } else {
        expect(git('rev-parse', intent.ref)).toBe(
          externalUpdate ? base : intent.commit,
        );
      }
    } finally {
      await host.close();
    }
  },
);

it('recovers abandoned candidate refs while protecting historical and externally changed refs', async () => {
  const { createTaskHost } = await import('./task-host.js');
  const { TaskStateStore } = await import('./task-state.js');
  const baseTree = git('rev-parse', base + '^{tree}');
  const tasks = new TaskStateStore(dbPath);
  const seal = (id: string) =>
    sealCandidate(
      root,
      baseTree,
      id,
      [{ path: 'file.txt', content: id }],
      undefined,
      (tree) => tasks.reserveCandidate(root, id, tree),
    );
  const history = await seal('history-candidate');
  const current = await seal('current-candidate');
  const orphan = await seal('orphan');
  const changed = await seal('changed');
  try {
    const snapshot = {
      revision: 0,
      candidateId: 'history-candidate',
      tree: history.tree,
      reviewItemIds: ['patch'],
      reviewedItemIds: [],
      policyId: 'policy',
      requiredCheckIds: ['tests'],
      verification: null,
      unresolvedConflict: false,
    };
    tasks.register(intent.taskId, {
      root,
      parent: base,
      expected: null,
      snapshot,
    });
    tasks.update(intent.taskId, 0, {
      ...snapshot,
      revision: 1,
      candidateId: 'current-candidate',
      tree: current.tree,
    });
    git('update-ref', changed.ref, baseTree);
  } finally {
    tasks.close();
  }

  const host = await createTaskHost(dbPath);
  try {
    expect(git('for-each-ref', orphan.ref)).toBe('');
    expect(git('rev-parse', changed.ref)).toBe(baseTree);
    expect(git('rev-parse', history.ref)).toBe(history.tree);
    expect(git('rev-parse', current.ref)).toBe(current.tree);
  } finally {
    await host.close();
  }
});
