import { describe, expect, it } from 'vitest';
import {
  evaluateDelivery,
  EvaluationStatus,
  UNVERIFIED_APPROVAL_ATTEMPT_ID,
  type DeliverySnapshot,
} from './delivery-gate.js';

const evidence = {
  candidateId: 'candidate-2',
  tree: 'tree-2',
  policyId: 'policy-3',
  attemptId: 'attempt-1',
  running: false,
  passedCheckIds: ['types', 'session-regression'],
};

const ready: DeliverySnapshot = {
  revision: 6,
  candidateId: 'candidate-2',
  tree: 'tree-2',
  reviewItemIds: ['file-1:hunk-1', 'file-2:hunk-2'],
  reviewedItemIds: ['file-1:hunk-1', 'file-2:hunk-2'],
  policyId: 'policy-3',
  requiredCheckIds: ['types', 'session-regression'],
  verification: evidence,
  unresolvedConflict: false,
};

describe('delivery gate', () => {
  it('binds a ready decision to the same candidate, attempt and revision', () => {
    expect(evaluateDelivery(ready, 6)).toEqual({
      status: EvaluationStatus.READY,
      revision: 6,
      candidateId: 'candidate-2',
      tree: 'tree-2',
      policyId: 'policy-3',
      attemptId: 'attempt-1',
    });
    expect(evaluateDelivery(ready, 5).status).toBe(
      EvaluationStatus.STALE_REVISION,
    );
  });

  it('requires coverage of each review item and each required check', () => {
    expect(
      evaluateDelivery(
        { ...ready, reviewedItemIds: ['file-1:hunk-1', 'unrelated'] },
        6,
      ).status,
    ).toBe(EvaluationStatus.REVIEW_REQUIRED);
    expect(
      evaluateDelivery(
        { ...ready, verification: { ...evidence, passedCheckIds: ['types'] } },
        6,
      ).status,
    ).toBe(EvaluationStatus.VERIFICATION_REQUIRED);
  });

  it('blocks on conflict, rerun, candidate replacement, or changed validation policy', () => {
    expect(
      evaluateDelivery({ ...ready, unresolvedConflict: true }, 6).status,
    ).toBe(EvaluationStatus.CONFLICT);
    for (const verification of [
      { ...evidence, running: true },
      { ...evidence, candidateId: 'candidate-1' },
      { ...evidence, tree: 'tree-1' },
      { ...evidence, policyId: 'policy-2' },
    ]) {
      expect(evaluateDelivery({ ...ready, verification }, 6).status).toBe(
        EvaluationStatus.VERIFICATION_REQUIRED,
      );
    }
  });

  it('allows explicit allowUnverified only when fully reviewed and not running or conflicted', () => {
    expect(
      evaluateDelivery({ ...ready, verification: null }, 6, {
        allowUnverified: true,
      }),
    ).toEqual({
      status: EvaluationStatus.READY,
      revision: 6,
      candidateId: 'candidate-2',
      tree: 'tree-2',
      policyId: 'policy-3',
      attemptId: UNVERIFIED_APPROVAL_ATTEMPT_ID,
    });
    expect(
      evaluateDelivery(
        { ...ready, verification: null, reviewedItemIds: ['file-1:hunk-1'] },
        6,
        { allowUnverified: true },
      ).status,
    ).toBe(EvaluationStatus.REVIEW_REQUIRED);
    expect(
      evaluateDelivery(
        { ...ready, verification: { ...evidence, running: true } },
        6,
        { allowUnverified: true },
      ).status,
    ).toBe(EvaluationStatus.VERIFICATION_REQUIRED);
  });
});
