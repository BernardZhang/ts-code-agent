import { validateRoot } from './directory-path.js';
import { deliverDirectory } from './directory-delivery.js';
import type { DeliveryIntentStore } from './delivery-intents.js';
import { reconcileRecordedDelivery } from './delivery-service.js';
import type { TaskStateStore } from './task-state.js';

/** Run before exposing Host commands. Unapplied intents remain awaiting a decision. */
export async function recoverDeliveries(
  intents: DeliveryIntentStore,
  tasks: TaskStateStore,
  signal?: AbortSignal,
) {
  for (const intent of intents.pending()) {
    signal?.throwIfAborted();
    const task = tasks.read(intent.taskId);
    const project = tasks.projectForTask(intent.taskId);
    if (project) {
      try {
        validateRoot(project.workspace);
      } catch {
        continue;
      }
    }
    if (task.directory) {
      // History remains usable when a private snapshot is temporarily unavailable.
      await deliverDirectory(intents, task, intent, false, signal).catch(() =>
        signal?.throwIfAborted(),
      );
    } else {
      await reconcileRecordedDelivery(intents, task.root, intent, signal);
    }
  }
}
