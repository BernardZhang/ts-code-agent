import { evaluateDelivery, EvaluationStatus } from '@ts-code-agent/code-agent';
import type { StoredIntent } from './delivery-intents.js';
import type { CandidateVerifier } from './isolated-validation.js';
import type { RegisteredTask } from './task-state.js';
import {
  DeliveryReadinessReason,
  IntentStatus,
  VERIFY_CHECK,
  type DeliveryReadiness,
} from './ui-contract.js';

export interface DeliveryReadinessContext {
  directoryWriteStarted?: boolean;
}

export function describeDeliveryReadiness(
  task: RegisteredTask,
  verifier: Pick<CandidateVerifier, 'policyId'> | undefined,
  intent: StoredIntent | undefined,
  context: DeliveryReadinessContext = {},
): DeliveryReadiness {
  const { snapshot } = task;
  const reasons: DeliveryReadinessReason[] = [];

  const reviewedSet = new Set(snapshot.reviewedItemIds);
  const reviewItemCount = snapshot.reviewItemIds.length;
  const reviewedCount = snapshot.reviewItemIds.filter((id) =>
    reviewedSet.has(id),
  ).length;

  const verification = snapshot.verification;
  const verificationMatchesCandidate =
    verification !== null &&
    !verification.running &&
    verification.candidateId === snapshot.candidateId &&
    verification.tree === snapshot.tree &&
    verification.policyId === snapshot.policyId;
  const passedSet = verificationMatchesCandidate
    ? new Set(verification.passedCheckIds)
    : new Set<string>();
  const requiredCheckCount = snapshot.requiredCheckIds.length;
  const passedRequiredCheckCount = snapshot.requiredCheckIds.filter((id) =>
    passedSet.has(id),
  ).length;

  if (intent?.status === IntentStatus.PUBLISHED) {
    reasons.push(DeliveryReadinessReason.DELIVERED);
  }
  if (intent?.status === IntentStatus.PENDING) {
    reasons.push(DeliveryReadinessReason.DELIVERY_PENDING);
  }
  if (
    task.directory &&
    context.directoryWriteStarted &&
    (intent?.status === IntentStatus.CONFLICT ||
      intent?.status === IntentStatus.PENDING)
  ) {
    reasons.push(DeliveryReadinessReason.DIRECTORY_WRITE_STARTED);
  }
  if (snapshot.unresolvedConflict || intent?.status === IntentStatus.CONFLICT) {
    reasons.push(DeliveryReadinessReason.CONFLICT);
  }

  if (reviewItemCount === 0) {
    reasons.push(DeliveryReadinessReason.NO_REVIEW_ITEMS);
  } else if (reviewedCount < reviewItemCount) {
    reasons.push(DeliveryReadinessReason.REVIEW_REQUIRED);
  }

  const requiresIsolatedCheck =
    snapshot.requiredCheckIds.includes(VERIFY_CHECK);
  if (requiresIsolatedCheck && !verifier) {
    reasons.push(DeliveryReadinessReason.VERIFICATION_NOT_CONFIGURED);
  } else if (
    requiresIsolatedCheck &&
    verifier &&
    snapshot.policyId !== verifier.policyId
  ) {
    reasons.push(DeliveryReadinessReason.VERIFICATION_POLICY_CHANGED);
  }

  if (verification?.running) {
    reasons.push(DeliveryReadinessReason.VERIFICATION_RUNNING);
  } else if (
    !verificationMatchesCandidate ||
    passedRequiredCheckCount < requiredCheckCount
  ) {
    reasons.push(DeliveryReadinessReason.VERIFICATION_REQUIRED);
  }

  const decision = evaluateDelivery(snapshot, snapshot.revision);
  if (reasons.length === 0 && decision.status === EvaluationStatus.READY) {
    return {
      ready: true,
      reasons: [DeliveryReadinessReason.READY],
      candidateId: snapshot.candidateId,
      revision: snapshot.revision,
      reviewedCount,
      reviewItemCount,
      passedRequiredCheckCount,
      requiredCheckCount,
    };
  }

  if (reasons.length === 0) {
    reasons.push(DeliveryReadinessReason.VERIFICATION_REQUIRED);
  }

  return {
    ready: false,
    reasons,
    candidateId: snapshot.candidateId,
    revision: snapshot.revision,
    reviewedCount,
    reviewItemCount,
    passedRequiredCheckCount,
    requiredCheckCount,
  };
}
