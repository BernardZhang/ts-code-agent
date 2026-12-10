import {
  DeliveryRefStatus,
  inspectDeliveryIntent,
  publishDeliveryCommit,
} from '@ts-code-agent/code-agent';
import {
  IntentStatus,
  type DeliveryIntent,
  type DeliveryIntentStore,
  type StoredIntent,
} from './delivery-intents.js';

/** Resolve only from a registered task repository; persistent records are authoritative. */
export async function reconcileRecordedDelivery(
  store: DeliveryIntentStore,
  root: string,
  { taskId, requestId }: Pick<DeliveryIntent, 'taskId' | 'requestId'>,
  signal?: AbortSignal,
): Promise<IntentStatus> {
  const stored = store.find(taskId, requestId);
  if (!stored) {
    throw new Error('Delivery intent does not exist.');
  }
  if (stored.status !== IntentStatus.PENDING) {
    return stored.status;
  }

  const observed = await inspectDeliveryIntent(
    root,
    stored.ref,
    stored.commit,
    stored.expected,
    signal,
  );
  if (observed.status === DeliveryRefStatus.PENDING) {
    return IntentStatus.PENDING;
  }
  const status =
    observed.status === DeliveryRefStatus.PUBLISHED
      ? IntentStatus.PUBLISHED
      : IntentStatus.CONFLICT;
  store.settle(taskId, requestId, status);
  return status;
}

/** The caller owns the task lock and has checked the current approval. */
export async function applyRecordedDelivery(
  store: DeliveryIntentStore,
  root: string,
  intent: DeliveryIntent,
  signal?: AbortSignal,
  requireRegistered = false,
): Promise<IntentStatus> {
  signal?.throwIfAborted();
  const { stored, created } = store.claim(intent, requireRegistered);
  if (!created) {
    return stored.status;
  }

  return publishRecordedDelivery(store, root, stored, signal);
}

export async function publishRecordedDelivery(
  store: DeliveryIntentStore,
  root: string,
  stored: StoredIntent,
  signal?: AbortSignal,
): Promise<IntentStatus> {
  if (stored.status !== IntentStatus.PENDING) {
    return stored.status;
  }
  try {
    await publishDeliveryCommit(
      root,
      stored.ref,
      stored.commit,
      stored.expected,
      signal,
    );
  } catch (error) {
    const status = await reconcileRecordedDelivery(store, root, stored);
    if (status !== IntentStatus.PENDING) {
      return status;
    }
    throw error;
  }
  store.settle(stored.taskId, stored.requestId, IntentStatus.PUBLISHED);
  return IntentStatus.PUBLISHED;
}
