import { isDeepStrictEqual } from 'node:util';
import {
  createDeliveryCommit,
  evaluateDelivery,
  EvaluationStatus,
} from '@ts-code-agent/code-agent';
import { deliverDirectory } from './directory-delivery.js';
import type {
  DeliveryIntent,
  DeliveryIntentStore,
} from './delivery-intents.js';
import { applyRecordedDelivery } from './delivery-service.js';
import type { RegisteredTask, TaskStateStore } from './task-state.js';

interface ApprovalRequest {
  taskId: string;
  requestId: string;
  revision: number;
  allowUnverified?: boolean;
}

/** readTask must return a synchronous, server-owned snapshot for a registered task. */
export async function approveTaskDelivery(
  store: DeliveryIntentStore,
  readTask: (taskId: string) => RegisteredTask,
  { taskId, requestId, revision, allowUnverified }: ApprovalRequest,
  signal?: AbortSignal,
  requireRegistered = false,
) {
  if (
    !/^[a-z0-9][a-z0-9-]{0,79}$/u.test(taskId) ||
    !requestId ||
    requestId.length > 128 ||
    !Number.isSafeInteger(revision) ||
    revision < 0
  ) {
    throw new TypeError('Invalid delivery approval request.');
  }
  signal?.throwIfAborted();
  const previous = () => {
    const stored = store.find(taskId, requestId);
    if (stored && stored.revision !== revision) {
      throw new Error(
        'Delivery request ID was reused for a different revision.',
      );
    }
    return stored;
  };
  const existing = previous();
  if (existing) {
    return existing.status;
  }

  const evaluationOptions = allowUnverified
    ? { allowUnverified: true }
    : undefined;
  const initial = readTask(taskId);
  const approval = evaluateDelivery(
    initial.snapshot,
    revision,
    evaluationOptions,
  );
  if (approval.status !== EvaluationStatus.READY) {
    throw new Error('Delivery approval rejected: ' + approval.status);
  }
  const commit = await createDeliveryCommit(
    initial.root,
    approval.tree,
    initial.parent,
    'Complete agent task ' + taskId,
    signal,
  );
  const concurrent = previous();
  if (concurrent) {
    return concurrent.status;
  }

  const latest = readTask(taskId);
  const checked = evaluateDelivery(
    latest.snapshot,
    revision,
    evaluationOptions,
  );
  if (checked.status !== EvaluationStatus.READY) {
    throw new Error('Delivery approval rejected: ' + checked.status);
  }
  if (
    !isDeepStrictEqual(approval, checked) ||
    initial.root !== latest.root ||
    initial.parent !== latest.parent ||
    initial.expected !== latest.expected
  ) {
    throw new Error(
      'Delivery approval rejected: ' + EvaluationStatus.STALE_REVISION,
    );
  }

  const intent: DeliveryIntent = {
    taskId,
    requestId,
    revision,
    candidateId: checked.candidateId,
    tree: checked.tree,
    attemptId: checked.attemptId,
    policyId: checked.policyId,
    ref: 'refs/heads/agent/' + taskId,
    expected: latest.expected,
    commit,
  };
  if (latest.directory) {
    const { stored, created } = store.claim(intent, requireRegistered);
    return created
      ? deliverDirectory(store, latest, stored, true, signal)
      : stored.status;
  }
  return applyRecordedDelivery(
    store,
    latest.root,
    intent,
    signal,
    requireRegistered,
  );
}

export function approveRegisteredTaskDelivery(
  store: DeliveryIntentStore,
  tasks: TaskStateStore,
  request: ApprovalRequest,
  signal?: AbortSignal,
) {
  return approveTaskDelivery(
    store,
    (id) => tasks.read(id),
    request,
    signal,
    true,
  );
}
