import { randomUUID } from 'node:crypto';
import {
  generateTaskCandidate,
  type CandidateTask,
} from './generate-task-candidate.js';
import { releaseCandidate } from './seal-candidate.js';

export const MAX_CANDIDATE_REPAIRS = 3;

interface CheckResult {
  exitCode: number;
  elapsedMs: number;
  output: string;
}

interface VerificationPolicy {
  readonly policyId: string;
  check(root: string, tree: string, signal?: AbortSignal): Promise<CheckResult>;
}

interface CandidateCheckAttempt extends CheckResult {
  candidateId: string;
  ref: string;
  tree: string;
  policyId: string;
}

type GeneratedCandidate = Awaited<ReturnType<typeof generateTaskCandidate>>;

/** Each revision is generated from the failed tree and checked by the same
 * host-selected policy. Only a completed check can authorize further repair. */
export async function verifyAndRepairCandidate(
  task: CandidateTask,
  initial: GeneratedCandidate,
  verifier: VerificationPolicy,
  maxRepairs = 0,
) {
  if (
    !Number.isInteger(maxRepairs) ||
    maxRepairs < 0 ||
    maxRepairs > MAX_CANDIDATE_REPAIRS
  ) {
    throw new RangeError('Invalid candidate repair limit.');
  }
  const { root, signal } = task;
  const { policyId } = verifier;
  const check = verifier.check.bind(verifier);
  const attempts: CandidateCheckAttempt[] = [];
  const revisions: GeneratedCandidate[] = [];
  let candidate = initial;

  try {
    for (;;) {
      signal?.throwIfAborted();
      if (attempts.some(({ tree }) => tree === candidate.tree)) {
        throw new Error('Repair repeated a previously failed candidate tree.');
      }
      const report = await check(root, candidate.tree, signal);
      signal?.throwIfAborted();
      if (
        !Number.isInteger(report.exitCode) ||
        report.exitCode < 0 ||
        report.exitCode > 255 ||
        !Number.isFinite(report.elapsedMs) ||
        report.elapsedMs < 0 ||
        typeof report.output !== 'string'
      ) {
        throw new Error('Verifier returned an invalid check result.');
      }
      const { candidateId, ref, tree } = candidate;
      attempts.push({
        candidateId,
        ref,
        tree,
        policyId,
        exitCode: report.exitCode,
        elapsedMs: report.elapsedMs,
        output: report.output,
      });
      if (report.exitCode === 0 || revisions.length === maxRepairs) {
        return { candidate, attempts };
      }
      candidate = await generateTaskCandidate({
        root,
        parent: task.parent,
        sourceTree: tree,
        candidateId: 'repair-' + randomUUID(),
        goal: task.goal,
        verificationFailure: report,
        context: task.context,
        provider: task.provider,
        model: task.model,
        ...(task.contextLength !== undefined && {
          contextLength: task.contextLength,
        }),
        ...(task.onEvent && { onEvent: task.onEvent }),
        ...(task.stream !== undefined && { stream: task.stream }),
        ...(signal && { signal }),
      });
      revisions.push(candidate);
    }
  } catch (error) {
    // The caller already owns the original reference. Revisions created here
    // have no recipient when verification fails to return a result.
    const cleanup = await Promise.allSettled(
      revisions.map(({ candidateId, tree }) =>
        releaseCandidate(root, candidateId, tree),
      ),
    );
    const failures = cleanup.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    );
    if (failures.length) {
      throw new AggregateError(
        [error, ...failures],
        'Candidate repair cleanup failed.',
      );
    }
    throw error;
  }
}
