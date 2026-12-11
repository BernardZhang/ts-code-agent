import { randomUUID } from 'node:crypto';
import type { CandidateVerifier } from './isolated-validation.js';
import type { TaskStateStore } from './task-state.js';

export const VERIFY_CHECK = 'isolated-validation';

export async function verifyTask(
  tasks: TaskStateStore,
  verifier: CandidateVerifier,
  taskId: string,
  revision: number,
  signal: AbortSignal,
) {
  const { root, snapshot } = tasks.read(taskId);
  if (
    snapshot.revision !== revision ||
    !snapshot.requiredCheckIds.includes(VERIFY_CHECK)
  ) {
    throw new Error('Verification revision or policy is invalid.');
  }
  const verification = {
    candidateId: snapshot.candidateId,
    tree: snapshot.tree,
    policyId: verifier.policyId,
    attemptId: randomUUID(),
    running: true,
    passedCheckIds: [],
  };
  tasks.update(taskId, revision, {
    ...snapshot,
    revision: revision + 1,
    policyId: verifier.policyId,
    verification,
  });

  let report;
  try {
    report = await verifier.check(root, snapshot.tree, signal, {
      id: verification.attemptId,
      remember: (socket) =>
        tasks.rememberValidationResource(verification.attemptId, socket),
      forget: () => tasks.forgetValidationResource(verification.attemptId),
    });
  } catch {
    report = { exitCode: null, elapsedMs: null, output: '' };
  }
  const latest = tasks.read(taskId).snapshot;
  if (
    latest.verification?.attemptId !== verification.attemptId ||
    latest.tree !== verification.tree ||
    latest.candidateId !== verification.candidateId ||
    latest.policyId !== verification.policyId
  ) {
    return;
  }
  const settled = {
    ...verification,
    running: false,
    passedCheckIds: report.exitCode === 0 ? [VERIFY_CHECK] : [],
    report,
  };
  tasks.update(taskId, latest.revision, {
    ...latest,
    revision: latest.revision + 1,
    verification: settled,
  });
  return settled;
}
