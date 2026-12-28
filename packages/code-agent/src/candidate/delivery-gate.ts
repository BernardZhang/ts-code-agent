import type { ReviewItem } from './review-items.js';

export enum EvaluationStatus {
  READY = 'ready',
  STALE_REVISION = 'staleRevision',
  CONFLICT = 'conflict',
  REVIEW_REQUIRED = 'reviewRequired',
  VERIFICATION_REQUIRED = 'verificationRequired',
}

export interface DeliveryVerification {
  candidateId: string;
  tree: string;
  policyId: string;
  attemptId: string;
  running: boolean;
  passedCheckIds: readonly string[];
  report?:
    | { exitCode: number | null; elapsedMs: number | null; output: string }
    | undefined;
}

/** Server-owned state read in the same transaction that records approval. */
export interface DeliverySnapshot {
  revision: number;
  candidateId: string;
  tree: string;
  reviewItemIds: readonly string[];
  reviewDetails?: readonly ReviewItem[] | undefined;
  patchDigest?: string | undefined;
  reviewedItemIds: readonly string[];
  policyId: string;
  requiredCheckIds: readonly string[];
  verification: DeliveryVerification | null;
  unresolvedConflict: boolean;
}

export type DeliveryDecision =
  | {
      status: EvaluationStatus.READY;
      revision: number;
      candidateId: string;
      tree: string;
      policyId: string;
      attemptId: string;
    }
  | { status: Exclude<EvaluationStatus, EvaluationStatus.READY> };

export interface DeliveryEvaluationOptions {
  allowUnverified?: boolean;
}

export const UNVERIFIED_APPROVAL_ATTEMPT_ID = 'unverified-manual-approval';

export function evaluateDelivery(
  snapshot: DeliverySnapshot,
  expectedRevision: number,
  options?: DeliveryEvaluationOptions,
): DeliveryDecision {
  if (snapshot.revision !== expectedRevision) {
    return { status: EvaluationStatus.STALE_REVISION };
  }
  if (snapshot.unresolvedConflict) {
    return { status: EvaluationStatus.CONFLICT };
  }

  const reviewed = new Set(snapshot.reviewedItemIds);
  if (
    snapshot.reviewItemIds.length === 0 ||
    !snapshot.reviewItemIds.every((id) => reviewed.has(id))
  ) {
    return { status: EvaluationStatus.REVIEW_REQUIRED };
  }

  const verification = snapshot.verification;
  if (options?.allowUnverified) {
    if (verification?.running) {
      return { status: EvaluationStatus.VERIFICATION_REQUIRED };
    }
    return {
      status: EvaluationStatus.READY,
      revision: snapshot.revision,
      candidateId: snapshot.candidateId,
      tree: snapshot.tree,
      policyId: snapshot.policyId,
      attemptId: verification?.attemptId ?? UNVERIFIED_APPROVAL_ATTEMPT_ID,
    };
  }
  if (
    !verification ||
    verification.running ||
    verification.candidateId !== snapshot.candidateId ||
    verification.tree !== snapshot.tree ||
    verification.policyId !== snapshot.policyId
  ) {
    return { status: EvaluationStatus.VERIFICATION_REQUIRED };
  }
  const passed = new Set(verification.passedCheckIds);
  if (!snapshot.requiredCheckIds.every((id) => passed.has(id))) {
    return { status: EvaluationStatus.VERIFICATION_REQUIRED };
  }

  return {
    status: EvaluationStatus.READY,
    revision: snapshot.revision,
    candidateId: snapshot.candidateId,
    tree: snapshot.tree,
    policyId: snapshot.policyId,
    attemptId: verification.attemptId,
  };
}
