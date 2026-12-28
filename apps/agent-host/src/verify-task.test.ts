import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { CandidateVerifier } from './isolated-validation.js';
import { TaskStateStore } from './task-state.js';
import {
  VerificationFailureKind,
  VerificationTaskError,
  VERIFY_CHECK,
  verifyTask,
} from './verify-task.js';

function baseTask(root: string) {
  return {
    root,
    parent: 'a'.repeat(40),
    expected: null,
    snapshot: {
      revision: 0,
      candidateId: 'cand-1',
      tree: 'b'.repeat(40),
      reviewItemIds: ['item-1'],
      reviewedItemIds: [],
      policyId: 'policy-1',
      requiredCheckIds: [VERIFY_CHECK],
      verification: null,
      unresolvedConflict: false,
    },
  };
}

it('distinguishes normal non-zero exit, verifier execution failure, and cancellation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agent-verify-task-'));
  const store = new TaskStateStore(join(dir, 'host.db'));
  try {
    store.register('task-1', baseTask(dir));

    const failingCheck: CandidateVerifier = {
      policyId: 'policy-1',
      async check() {
        return { exitCode: 2, elapsedMs: 12, output: 'test failed' };
      },
    };
    const failedReport = await verifyTask(
      store,
      failingCheck,
      'task-1',
      0,
      new AbortController().signal,
    );
    expect(failedReport?.running).toBe(false);
    expect(failedReport?.passedCheckIds).toEqual([]);
    expect(failedReport?.report.exitCode).toBe(2);

    const brokenVerifier: CandidateVerifier = {
      policyId: 'policy-1',
      async check() {
        throw new Error('docker daemon unreachable');
      },
    };
    await expect(
      verifyTask(
        store,
        brokenVerifier,
        'task-1',
        2,
        new AbortController().signal,
      ),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof VerificationTaskError &&
        error.kind === VerificationFailureKind.EXECUTION_FAILED,
    );
    const afterBroken = store.read('task-1').snapshot;
    expect(afterBroken.verification?.running).toBe(false);
    expect(afterBroken.verification?.passedCheckIds).toEqual([]);
    expect(afterBroken.verification?.report?.exitCode).toBeNull();

    const controller = new AbortController();
    const cancellingVerifier: CandidateVerifier = {
      policyId: 'policy-1',
      async check(_root, _tree, signal) {
        controller.abort();
        signal?.throwIfAborted();
        return { exitCode: 0, elapsedMs: 1, output: '' };
      },
    };
    await expect(
      verifyTask(
        store,
        cancellingVerifier,
        'task-1',
        afterBroken.revision,
        controller.signal,
      ),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof VerificationTaskError &&
        error.kind === VerificationFailureKind.CANCELLED,
    );
    const afterCancel = store.read('task-1').snapshot;
    expect(afterCancel.verification?.running).toBe(false);
    expect(afterCancel.verification?.passedCheckIds).toEqual([]);
    expect(afterCancel.verification?.report?.exitCode).toBeNull();
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('preserves concurrent same-candidate reviews and refuses to overwrite a newer candidate', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agent-verify-concurrent-'));
  const store = new TaskStateStore(join(dir, 'host.db'));
  try {
    store.register('task-review', baseTask(dir));
    const reviewDuringVerify: CandidateVerifier = {
      policyId: 'policy-1',
      async check() {
        const current = store.read('task-review').snapshot;
        store.update('task-review', current.revision, {
          ...current,
          revision: current.revision + 1,
          reviewedItemIds: ['item-1'],
        });
        return { exitCode: 0, elapsedMs: 5, output: 'ok' };
      },
    };
    const settled = await verifyTask(
      store,
      reviewDuringVerify,
      'task-review',
      0,
      new AbortController().signal,
    );
    expect(settled?.passedCheckIds).toEqual([VERIFY_CHECK]);
    const latest = store.read('task-review').snapshot;
    expect(latest.reviewedItemIds).toEqual(['item-1']);
    expect(latest.verification?.passedCheckIds).toEqual([VERIFY_CHECK]);

    store.register('task-replaced', baseTask(dir));
    const replacedDuringCancel: CandidateVerifier = {
      policyId: 'policy-1',
      async check() {
        const current = store.read('task-replaced').snapshot;
        store.update('task-replaced', current.revision, {
          ...current,
          revision: current.revision + 1,
          candidateId: 'cand-2',
          tree: 'c'.repeat(40),
          verification: null,
        });
        throw new DOMException('aborted', 'AbortError');
      },
    };
    const controller = new AbortController();
    controller.abort();
    await expect(
      verifyTask(
        store,
        replacedDuringCancel,
        'task-replaced',
        0,
        controller.signal,
      ),
    ).rejects.toThrow(VerificationTaskError);
    const replaced = store.read('task-replaced').snapshot;
    expect(replaced.candidateId).toBe('cand-2');
    expect(replaced.verification).toBeNull();
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
