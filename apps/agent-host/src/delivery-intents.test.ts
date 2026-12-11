import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { DeliveryIntentStore, IntentStatus } from './delivery-intents.js';

let dir: string;
let path: string;

const intent = {
  taskId: 'task-1',
  requestId: 'request-1',
  revision: 6,
  candidateId: 'candidate-2',
  tree: 'a'.repeat(40),
  policyId: 'policy-3',
  attemptId: 'attempt-1',
  ref: 'refs/heads/agent/task-1',
  expected: null,
  commit: 'b'.repeat(40),
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agent-host-'));
  path = join(dir, 'host.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('recovers an immutable delivery intent after closing and reopening the database', () => {
  const store = new DeliveryIntentStore(path);
  try {
    store.record(intent);
  } finally {
    store.close();
  }
  const reopened = new DeliveryIntentStore(path);
  try {
    expect(reopened.pending()).toEqual([
      { ...intent, status: IntentStatus.PENDING },
    ]);
    expect(reopened.record(intent)).toEqual({
      ...intent,
      status: IntentStatus.PENDING,
    });
    reopened.settle(intent.taskId, intent.requestId, IntentStatus.PUBLISHED);
    expect(reopened.pending()).toEqual([]);
    expect(reopened.record(intent).status).toBe(IntentStatus.PUBLISHED);
  } finally {
    reopened.close();
  }
});

it('rejects a competing delivery and rejects reusing an id with changed evidence', () => {
  const first = new DeliveryIntentStore(path);
  const second = new DeliveryIntentStore(path);
  try {
    first.record(intent);
    expect(() =>
      second.record({ ...intent, requestId: 'request-2' }),
    ).toThrow();
    expect(() =>
      second.record({ ...intent, attemptId: 'attempt-2' }),
    ).toThrow();
    expect(first.pending()).toHaveLength(1);
  } finally {
    second.close();
    first.close();
  }
});

it('migrates legacy intent records and preserves the approval on withdrawal', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const legacy = new DatabaseSync(path);
  try {
    legacy.exec(`
      CREATE TABLE delivery_intents (
        taskId TEXT NOT NULL, requestId TEXT NOT NULL, revision INTEGER NOT NULL,
        candidateId TEXT NOT NULL, tree TEXT NOT NULL, policyId TEXT NOT NULL,
        attemptId TEXT NOT NULL, ref TEXT NOT NULL, expected TEXT, "commit" TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('pending', 'published', 'conflict')),
        PRIMARY KEY (taskId, requestId)
      ) STRICT;
    `);
    legacy
      .prepare(
        'INSERT INTO delivery_intents VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        intent.taskId,
        intent.requestId,
        intent.revision,
        intent.candidateId,
        intent.tree,
        intent.policyId,
        intent.attemptId,
        intent.ref,
        intent.expected,
        intent.commit,
        IntentStatus.PENDING,
      );
  } finally {
    legacy.close();
  }
  const store = new DeliveryIntentStore(path);
  try {
    expect(store.pending()).toEqual([
      { ...intent, status: IntentStatus.PENDING },
    ]);
    store.settle(intent.taskId, intent.requestId, IntentStatus.WITHDRAWN);
    expect(store.pending()).toEqual([]);
    expect(store.latest(intent.taskId)).toEqual({
      ...intent,
      status: IntentStatus.WITHDRAWN,
    });
  } finally {
    store.close();
  }
});
