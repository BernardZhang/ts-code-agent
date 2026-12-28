import { randomUUID } from 'node:crypto';
import type { CandidateVerifier } from './isolated-validation.js';
import type { TaskStateStore } from './task-state.js';
import { VERIFY_CHECK } from './ui-contract.js';

export { VERIFY_CHECK };

export enum VerificationFailureKind {
  CANCELLED = 'cancelled',
  EXECUTION_FAILED = 'execution_failed',
}

export class VerificationTaskError extends Error {
  readonly kind: VerificationFailureKind;

  constructor(
    kind: VerificationFailureKind,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'VerificationTaskError';
    this.kind = kind;
  }
}

const STALE_TASK_UPDATE_MESSAGE =
  'Task revision is stale, missing, or delivery is pending.';
const MAX_SETTLE_ATTEMPTS = 5;

function isAbortError(error: unknown, signal: AbortSignal): boolean {
  return (
    signal.aborted ||
    (error instanceof Error && error.name === 'AbortError') ||
    (typeof DOMException !== 'undefined' &&
      error instanceof DOMException &&
      error.name === 'AbortError')
  );
}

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

  function settleAttempt(
    report: {
      exitCode: number | null;
      elapsedMs: number | null;
      output: string;
    },
    passedCheckIds: string[],
  ) {
    for (let attempt = 0; attempt < MAX_SETTLE_ATTEMPTS; attempt += 1) {
      const latest = tasks.read(taskId).snapshot;
      if (
        latest.verification?.attemptId !== verification.attemptId ||
        latest.verification.running !== true ||
        latest.tree !== verification.tree ||
        latest.candidateId !== verification.candidateId ||
        latest.policyId !== verification.policyId
      ) {
        return undefined;
      }
      const settled = {
        ...verification,
        running: false,
        passedCheckIds,
        report,
      };
      try {
        tasks.update(taskId, latest.revision, {
          ...latest,
          revision: latest.revision + 1,
          verification: settled,
        });
        tasks.saveVerification(taskId,verification.attemptId,report);
        return settled;
      } catch (error) {
        if (
          error instanceof Error &&
          error.message === STALE_TASK_UPDATE_MESSAGE &&
          attempt + 1 < MAX_SETTLE_ATTEMPTS
        ) {
          continue;
        }
        throw error;
      }
    }
    return undefined;
  }

  let report;
  try {
    report = await verifier.check(root, snapshot.tree, signal, {
      id: verification.attemptId,
      remember: (socket) =>
        tasks.rememberValidationResource(verification.attemptId, socket),
      forget: () => tasks.forgetValidationResource(verification.attemptId),
    });
  } catch (error) {
    settleAttempt({ exitCode: null, elapsedMs: null, output: '' }, []);
    if (isAbortError(error, signal)) {
      throw new VerificationTaskError(
        VerificationFailureKind.CANCELLED,
        'Isolated verification was cancelled.',
        { cause: error },
      );
    }
    throw new VerificationTaskError(
      VerificationFailureKind.EXECUTION_FAILED,
      'Isolated verification execution failed.',
      { cause: error },
    );
  }

  if (signal.aborted) {
    settleAttempt({ exitCode: null, elapsedMs: null, output: '' }, []);
    throw new VerificationTaskError(
      VerificationFailureKind.CANCELLED,
      'Isolated verification was cancelled.',
      { cause: signal.reason },
    );
  }

  return settleAttempt(report, report.exitCode === 0 ? [VERIFY_CHECK] : []);
}
