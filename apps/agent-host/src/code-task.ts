import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  hashReviewPatch,
  readCandidateDiff,
  resolveCommitTree,
  resolveRepositoryHead,
  type generateTaskCandidate,
  type verifyAndRepairCandidate,
} from '@ts-code-agent/code-agent';
import { approveRegisteredTaskDelivery } from './approve-task-delivery.js';
import { DeliveryIntentStore, IntentStatus } from './delivery-intents.js';
import { listDirectoryChanges } from './directory-delivery.js';
import { validateRoot, type DirectoryTarget } from './directory-path.js';
import { snapshotDirectory } from './directory-snapshot.js';
import type { CandidateVerifier } from './isolated-validation.js';
import { TaskStateStore } from './task-state.js';
import { VERIFY_CHECK } from './verify-task.js';
import {
  resolveWorkspace,
  WorkspaceMode,
  type ResolvedWorkspace,
} from './workspace.js';

export {
  configuredCandidateVerifier,
  type CandidateVerifier,
} from './isolated-validation.js';

export interface CodeTaskWorkspace {
  selected: ResolvedWorkspace;
  root: string;
  parent: string;
  directory?: DirectoryTarget;
}

export async function captureCodeTaskWorkspace(
  path: string,
  state: string,
  signal: AbortSignal,
): Promise<CodeTaskWorkspace> {
  const selected = await resolveWorkspace(path);
  validateRoot(selected);
  if (selected.mode === WorkspaceMode.GIT) {
    return {
      selected,
      root: selected.path,
      parent: await resolveRepositoryHead(selected.path, signal),
    };
  }
  const captured = await snapshotDirectory(
    selected.path,
    state,
    signal,
    selected.identity,
  );
  return { selected, ...captured };
}

/** Keep ownership records for Docker recovery in the same format as a Host run. */
export function journalCodeTaskVerifier(
  state: string,
  verifier: CandidateVerifier,
): CandidateVerifier {
  return {
    policyId: verifier.policyId,
    async check(root, tree, signal) {
      const tasks = new TaskStateStore(join(state, 'host.db'));
      const id = randomUUID();
      try {
        return await verifier.check(root, tree, signal, {
          id,
          remember: (socket) => tasks.rememberValidationResource(id, socket),
          forget: () => tasks.forgetValidationResource(id),
        });
      } finally {
        tasks.close();
      }
    },
  };
}

type Candidate = Awaited<ReturnType<typeof generateTaskCandidate>>;
type Attempt = Awaited<
  ReturnType<typeof verifyAndRepairCandidate>
>['attempts'][number];

/** Called after the terminal reader explicitly approved the displayed patch digest. */
export async function deliverReviewedCodeTask(
  state: string,
  workspace: CodeTaskWorkspace,
  candidate: Candidate,
  attempt: Attempt,
  reviewedDigest: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  validateRoot(workspace.selected);
  if (
    attempt.exitCode !== 0 ||
    attempt.tree !== candidate.tree ||
    attempt.candidateId !== candidate.candidateId ||
    reviewedDigest !== candidate.patchDigest
  ) {
    throw new Error('Candidate verification or review is stale.');
  }
  const { root, parent, directory } = workspace;
  const base = await resolveCommitTree(root, parent, signal);
  const patch = await readCandidateDiff(root, base, candidate.tree, { signal });
  if (hashReviewPatch(patch) !== reviewedDigest) {
    throw new Error('Reviewed patch changed.');
  }
  if (directory) {
    await listDirectoryChanges(root, parent, candidate.tree, directory, signal);
  }
  const database = join(state, 'host.db');
  const tasks = new TaskStateStore(database);
  try {
    const { candidateId, tree, reviewDetails } = candidate;
    const reviewItemIds = reviewDetails.map(({ id }) => id);
    const { policyId, exitCode, elapsedMs, output } = attempt;
    tasks.register(candidateId, {
      root,
      parent,
      expected: null,
      ...(directory && { directory }),
      snapshot: {
        revision: 0,
        candidateId,
        tree,
        policyId,
        patchDigest: reviewedDigest,
        reviewDetails,
        reviewItemIds,
        reviewedItemIds: reviewItemIds,
        requiredCheckIds: [VERIFY_CHECK],
        unresolvedConflict: false,
        verification: {
          candidateId,
          tree,
          policyId,
          attemptId: randomUUID(),
          running: false,
          passedCheckIds: [VERIFY_CHECK],
          report: { exitCode, elapsedMs, output },
        },
      },
    });
    const intents = new DeliveryIntentStore(database);
    try {
      const status = await approveRegisteredTaskDelivery(
        intents,
        tasks,
        {
          taskId: candidateId,
          revision: 0,
          requestId: randomUUID(),
        },
        signal,
      );
      if (status !== IntentStatus.PUBLISHED) {
        throw new Error('Delivery status: ' + status);
      }
      return directory?.path ?? 'refs/heads/agent/' + candidateId;
    } finally {
      intents.close();
    }
  } finally {
    tasks.close();
  }
}
