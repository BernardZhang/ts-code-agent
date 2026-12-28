import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { StoredIntent } from './delivery-intents.js';
import { describeDeliveryReadiness } from './delivery-readiness.js';
import { createTaskHost } from './task-host.js';
import { TaskStateStore, type RegisteredTask } from './task-state.js';
import {
  DeliveryReadinessReason,
  IntentStatus,
  VERIFY_CHECK,
  taskDetailSchema,
} from './ui-contract.js';

function makeTask(
  overrides: Partial<RegisteredTask['snapshot']> = {},
  extra: Partial<RegisteredTask> = {},
): RegisteredTask {
  return {
    root: '/workspace',
    parent: 'a'.repeat(40),
    expected: null,
    ...extra,
    snapshot: {
      revision: 3,
      candidateId: 'cand-1',
      tree: 'b'.repeat(40),
      reviewItemIds: ['item-1', 'item-2'],
      reviewedItemIds: ['item-1', 'item-2'],
      policyId: 'policy-1',
      requiredCheckIds: [VERIFY_CHECK],
      verification: {
        candidateId: 'cand-1',
        tree: 'b'.repeat(40),
        policyId: 'policy-1',
        attemptId: 'attempt-1',
        running: false,
        passedCheckIds: [VERIFY_CHECK],
        report: { exitCode: 0, elapsedMs: 10, output: 'ok' },
      },
      unresolvedConflict: false,
      ...overrides,
    },
  };
}

function makeIntent(status: IntentStatus): StoredIntent {
  return {
    taskId: 'task-1',
    requestId: 'req-1',
    revision: 3,
    candidateId: 'cand-1',
    tree: 'b'.repeat(40),
    policyId: 'policy-1',
    attemptId: 'attempt-1',
    ref: 'refs/heads/agent/task-1',
    expected: null,
    commit: 'c'.repeat(40),
    status,
  };
}

const verifier = { policyId: 'policy-1' };

it('reports READY when all reviews, verification, and policy match with no active delivery blockers', () => {
  const readiness = describeDeliveryReadiness(makeTask(), verifier, undefined);
  expect(readiness).toEqual({
    ready: true,
    reasons: [DeliveryReadinessReason.READY],
    candidateId: 'cand-1',
    revision: 3,
    reviewedCount: 2,
    reviewItemCount: 2,
    passedRequiredCheckCount: 1,
    requiredCheckCount: 1,
  });
});

it('reports all distinct blocking reasons accurately', () => {
  expect(
    describeDeliveryReadiness(
      makeTask({ reviewItemIds: [], reviewedItemIds: [] }),
      verifier,
      undefined,
    ).reasons,
  ).toContain(DeliveryReadinessReason.NO_REVIEW_ITEMS);

  const partialReview = describeDeliveryReadiness(
    makeTask({ reviewedItemIds: ['item-1'] }),
    verifier,
    undefined,
  );
  expect(partialReview.ready).toBe(false);
  expect(partialReview.reviewedCount).toBe(1);
  expect(partialReview.reasons).toContain(
    DeliveryReadinessReason.REVIEW_REQUIRED,
  );

  expect(
    describeDeliveryReadiness(makeTask(), undefined, undefined).reasons,
  ).toContain(DeliveryReadinessReason.VERIFICATION_NOT_CONFIGURED);

  expect(
    describeDeliveryReadiness(
      makeTask({ policyId: 'old-policy' }),
      verifier,
      undefined,
    ).reasons,
  ).toEqual(
    expect.arrayContaining([
      DeliveryReadinessReason.VERIFICATION_POLICY_CHANGED,
      DeliveryReadinessReason.VERIFICATION_REQUIRED,
    ]),
  );

  const staleEvidence = describeDeliveryReadiness(
    makeTask({
      verification: {
        candidateId: 'cand-old',
        tree: 'b'.repeat(40),
        policyId: 'policy-1',
        attemptId: 'attempt-old',
        running: false,
        passedCheckIds: [VERIFY_CHECK],
      },
    }),
    verifier,
    undefined,
  );
  expect(staleEvidence.passedRequiredCheckCount).toBe(0);
  expect(staleEvidence.reasons).toContain(
    DeliveryReadinessReason.VERIFICATION_REQUIRED,
  );

  const running = describeDeliveryReadiness(
    makeTask({
      verification: {
        candidateId: 'cand-1',
        tree: 'b'.repeat(40),
        policyId: 'policy-1',
        attemptId: 'attempt-2',
        running: true,
        passedCheckIds: [],
      },
    }),
    verifier,
    undefined,
  );
  expect(running.reasons).toContain(
    DeliveryReadinessReason.VERIFICATION_RUNNING,
  );

  expect(
    describeDeliveryReadiness(
      makeTask(),
      verifier,
      makeIntent(IntentStatus.PUBLISHED),
    ).reasons,
  ).toContain(DeliveryReadinessReason.DELIVERED);

  expect(
    describeDeliveryReadiness(
      makeTask(),
      verifier,
      makeIntent(IntentStatus.PENDING),
    ).reasons,
  ).toContain(DeliveryReadinessReason.DELIVERY_PENDING);

  const partialWriteConflict = describeDeliveryReadiness(
    makeTask({}, { directory: { path: '/workspace', identity: '1:1' } }),
    verifier,
    makeIntent(IntentStatus.CONFLICT),
    { directoryWriteStarted: true },
  );
  expect(partialWriteConflict.reasons).toEqual(
    expect.arrayContaining([
      DeliveryReadinessReason.DIRECTORY_WRITE_STARTED,
      DeliveryReadinessReason.CONFLICT,
    ]),
  );
});

it('returns deliveryReadiness from GET /api/tasks/:id and still enforces server-side approval checks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agent-readiness-host-'));
  const dbPath = join(dir, 'host.db');
  const task = makeTask(
    { revision: 0, reviewedItemIds: ['item-1', 'item-2'] },
    { root: dir },
  );
  const store = new TaskStateStore(dbPath);
  try {
    store.register('task-1', task, 'Goal');
  } finally {
    store.close();
  }

  const host = await createTaskHost(dbPath, undefined, {
    policyId: 'policy-1',
    async check() {
      return { exitCode: 0, elapsedMs: 1, output: '' };
    },
  });
  try {
    const getRes = await host.request('GET', '/api/tasks/task-1');
    expect(getRes.status).toBe(200);
    const parsed = taskDetailSchema.parse(JSON.parse(getRes.body));
    expect(parsed.deliveryReadiness?.ready).toBe(true);
    expect(parsed.deliveryReadiness?.reasons).toEqual([
      DeliveryReadinessReason.READY,
    ]);

    // Uncheck a review item so server-side revision & readiness change after UI saw ready=true.
    const unreview = await host.request(
      'POST',
      '/api/tasks/task-1/review',
      'application/json',
      JSON.stringify({ revision: 0, item: 'item-1' }),
    );
    expect(unreview.status).toBe(200);

    // Approving with stale revision 0 is rejected by Host.
    const staleApprove = await host.request(
      'POST',
      '/api/tasks/task-1/approve',
      'application/json',
      JSON.stringify({ revision: 0, requestId: 'req-stale' }),
    );
    expect(staleApprove.status).toBe(409);

    // Approving with current revision 1 is also rejected because item-1 is unreviewed.
    const unreviewedApprove = await host.request(
      'POST',
      '/api/tasks/task-1/approve',
      'application/json',
      JSON.stringify({ revision: 1, requestId: 'req-unreviewed' }),
    );
    expect(unreviewedApprove.status).toBe(409);

    // Even with allowUnverified=true, a Host WITH a configured verifier still rejects unverified approval.
    const bypassAttempt = await host.request(
      'POST',
      '/api/tasks/task-1/approve',
      'application/json',
      JSON.stringify({
        revision: 1,
        requestId: 'req-bypass',
        allowUnverified: true,
      }),
    );
    expect(bypassAttempt.status).toBe(409);
  } finally {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('allows explicit allowUnverified approval only when no verifier is configured and all review items are checked', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agent-unverified-approve-'));
  const dbPath = join(dir, 'host.db');
  const task = makeTask(
    {
      revision: 0,
      policyId: 'local-verification-v1',
      reviewedItemIds: ['item-1'],
      verification: null,
    },
    { root: dir },
  );
  const store = new TaskStateStore(dbPath);
  try {
    store.register('task-unverified', task, 'Demo without docker');
  } finally {
    store.close();
  }

  const host = await createTaskHost(dbPath);
  try {
    // Incomplete review (1/2) is rejected even with allowUnverified=true.
    const incomplete = await host.request(
      'POST',
      '/api/tasks/task-unverified/approve',
      'application/json',
      JSON.stringify({
        revision: 0,
        requestId: 'req-incomplete',
        allowUnverified: true,
      }),
    );
    expect(incomplete.status).toBe(409);

    // Without allowUnverified=true, approval is still rejected.
    const reviewSecond = await host.request(
      'POST',
      '/api/tasks/task-unverified/review',
      'application/json',
      JSON.stringify({ revision: 0, item: 'item-2' }),
    );
    expect(reviewSecond.status).toBe(200);
    const missingFlag = await host.request(
      'POST',
      '/api/tasks/task-unverified/approve',
      'application/json',
      JSON.stringify({ revision: 1, requestId: 'req-no-flag' }),
    );
    expect(missingFlag.status).toBe(409);
  } finally {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  }
});
