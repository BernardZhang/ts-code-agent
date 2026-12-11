import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { DeliveryIntentStore } from './delivery-intents.js';
import { TaskStateStore, type RegisteredTask } from './task-state.js';

let dir: string;
let path: string;
const task: RegisteredTask = {
  root: '/tmp/registered-repository',
  parent: 'b'.repeat(40),
  expected: null,
  snapshot: {
    revision: 0,
    candidateId: 'candidate-1',
    tree: 'a'.repeat(40),
    reviewItemIds: ['patch'],
    reviewedItemIds: [],
    policyId: 'policy-1',
    requiredCheckIds: ['tests'],
    verification: null,
    unresolvedConflict: false,
  },
};
const checked = { ...task.snapshot, revision: 1, reviewedItemIds: ['patch'] };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agent-task-state-'));
  path = join(dir, 'host.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('persists task revisions and rejects a stale update', () => {
  const writer = new TaskStateStore(path);
  try {
    writer.register('task-1', task);
    writer.update('task-1', 0, checked);
    expect(() => writer.update('task-1', 0, checked)).toThrow(/revision/i);
  } finally {
    writer.close();
  }
  const resumed = new TaskStateStore(path);
  try {
    expect(resumed.read('task-1')).toEqual({ ...task, snapshot: checked });
  } finally {
    resumed.close();
  }
});

it('holds the task revision while a delivery intent is pending', () => {
  const tasks = new TaskStateStore(path);
  const deliveries = new DeliveryIntentStore(path);
  try {
    tasks.register('task-1', task);
    deliveries.record({
      taskId: 'task-1',
      requestId: 'delivery-1',
      revision: 0,
      candidateId: task.snapshot.candidateId,
      tree: task.snapshot.tree,
      policyId: task.snapshot.policyId,
      attemptId: 'attempt-1',
      ref: 'refs/heads/agent/task-1',
      expected: null,
      commit: 'c'.repeat(40),
    });
    expect(() => tasks.update('task-1', 0, checked)).toThrow(/pending/i);
    expect(tasks.read('task-1').snapshot.revision).toBe(0);
  } finally {
    deliveries.close();
    tasks.close();
  }
});

it('does not record an approval after a separate connection advances the task revision', () => {
  const tasks = new TaskStateStore(path);
  const deliveries = new DeliveryIntentStore(path);
  try {
    tasks.register('task-1', task);
    tasks.update('task-1', 0, checked);
    expect(() =>
      deliveries.claim(
        {
          taskId: 'task-1',
          requestId: 'stale-approval',
          revision: 0,
          candidateId: task.snapshot.candidateId,
          tree: task.snapshot.tree,
          policyId: task.snapshot.policyId,
          attemptId: 'attempt-1',
          ref: 'refs/heads/agent/task-1',
          expected: null,
          commit: 'c'.repeat(40),
        },
        true,
      ),
    ).toThrow(/revision/i);
    expect(deliveries.pending()).toEqual([]);
  } finally {
    deliveries.close();
    tasks.close();
  }
});

it('archives the prior candidate once and rejects stale replacement', () => {
  const tasks = new TaskStateStore(path);
  try {
    tasks.register('task-1', task);
    tasks.update('task-1', 0, checked);
    const replacement = {
      ...checked,
      revision: 2,
      candidateId: 'candidate-2',
      tree: 'c'.repeat(40),
      reviewedItemIds: [],
    };
    tasks.update('task-1', 1, replacement);
    expect(() => tasks.update('task-1', 1, replacement)).toThrow(/stale/u);
    expect(tasks.history('task-1')).toEqual([checked]);
    expect(tasks.read('task-1').snapshot).toEqual(replacement);
  } finally {
    tasks.close();
  }
});

it('invalidates verification interrupted before Host restart', () => {
  const tasks = new TaskStateStore(path);
  try {
    tasks.register('task-1', task);
    const running = {
      candidateId: task.snapshot.candidateId,
      tree: task.snapshot.tree,
      policyId: task.snapshot.policyId,
      attemptId: 'interrupted-attempt',
      running: true,
      passedCheckIds: [],
    };
    tasks.update('task-1', 0, { ...checked, verification: running });
    tasks.recoverInterruptedVerification();
    const recovered = tasks.read('task-1').snapshot;
    expect(recovered.revision).toBe(checked.revision + 1);
    expect(recovered.verification).toMatchObject({
      attemptId: running.attemptId,
      running: false,
      passedCheckIds: [],
      report: { exitCode: null },
    });
    tasks.recoverInterruptedVerification();
    expect(tasks.read('task-1').snapshot).toEqual(recovered);
  } finally {
    tasks.close();
  }
});
