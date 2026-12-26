import { ConversationStream } from './conversations/conversation-stream.js';
import { createConversationService } from './conversations/conversation-service.js';
import { conversationRoutes } from './conversations/conversation-routes.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { releaseCandidate } from '@ts-code-agent/code-agent';
import { isSpeechRoute } from './speech/speech-contract.js';
import type { SpeechProvider } from './speech/speech-provider.js';
import { speechRoutes } from './speech/speech-routes.js';
import { WhisperLocalProvider } from './speech/whisper-provider.js';
import {
  createTaskService,
  json,
  parseBody,
  TASK_PATH,
  type TaskHostResponse,
} from './task-service.js';
import { HostErrorCode, ConversationErrorCode } from './ui-contract.js';
import { RunActivity } from './run-activity.js';
import { TaskStateStore } from './task-state.js';
import { DeliveryIntentStore } from './delivery-intents.js';
import { recoverDeliveries } from './recover-deliveries.js';
import { reconcilePendingDirectCheckpoints } from './direct-delivery.js';
import {
  recoverValidationContainer,
  type CandidateVerifier,
} from './isolated-validation.js';
import type { ReadModelCatalog } from './model-catalog.js';
import type { DirectValidationRuntime } from './direct-verify.js';
import type { RunTask } from './run-task.js';
import type { ResolvedWorkspace, WorkspaceAccessError } from './workspace.js';
export type { TaskHostResponse } from './task-service.js';

export async function createTaskHost(
  databasePath: string,
  runTask?: RunTask,
  verifier?: CandidateVerifier,
  canRunTask = () => Boolean(runTask),
  workspace?: () => ResolvedWorkspace | WorkspaceAccessError | undefined,
  readModelCatalog?: ReadModelCatalog,
  readPickedProjectWorkspace?: () => ResolvedWorkspace | undefined,
  readDefaultRunner = () => (canRunTask() ? runTask : undefined),
  createProjectRunner?: (
    project: NonNullable<ReturnType<TaskStateStore['project']>>,
  ) => RunTask | undefined,
  directRuntime?: DirectValidationRuntime,
  speechProvider: SpeechProvider = new WhisperLocalProvider(),
) {
  const activity = new RunActivity(databasePath);
  let tasks: TaskStateStore;
  try {
    tasks = new TaskStateStore(databasePath);
  } catch (error) {
    activity.close();
    throw error;
  }
  let intents: DeliveryIntentStore;
  try {
    intents = new DeliveryIntentStore(databasePath);
  } catch (error) {
    tasks.close();
    activity.close();
    throw error;
  }

  let ledger: ReturnType<TaskStateStore['openConversationLedger']>;
  try {
    ledger = tasks.openConversationLedger(activity.snapshot().hostId);
    for (const reservation of tasks.orphanedCandidates()) {
      try {
        await releaseCandidate(
          reservation.root,
          reservation.id,
          reservation.tree,
        );
        tasks.forgetCandidate(reservation.root, reservation.id);
      } catch {
        // Keep ambiguous references reserved for a later recovery.
      }
    }
    tasks.recoverInterruptedVerification();
    for (const resource of tasks.validationResources()) {
      try {
        await recoverValidationContainer(resource.socket, resource.id);
        tasks.forgetValidationResource(resource.id);
      } catch {
        // An unavailable Docker daemon or ownership mismatch leaves the resource registered.
      }
    }
    await recoverDeliveries(intents, tasks);
    await reconcilePendingDirectCheckpoints(tasks);
    ledger.recoverInterrupted();
  } catch (error) {
    intents.close();
    tasks.close();
    activity.close();
    throw error;
  }
  const inFlight = new Set<Promise<unknown>>();
  const taskOperations = new Map<string, string>();
  const shutdown = new AbortController();
  const taskService = createTaskService({
    databasePath,
    tasks,
    intents,
    activity,
    shutdown,
    verifier,
    directRuntime,
    readModelCatalog,
    readDefaultRunner,
    createProjectRunner,
    canRunTask,
    workspace,
    readPickedProjectWorkspace,
  });
  const conversations = createConversationService(
    ledger,
    tasks,
    intents,
    taskService,
    workspace,
    inFlight,
  );
  const activeRequests = new Map<
    string,
    { fingerprint: string; request: Promise<TaskHostResponse> }
  >();
  const activeDrafts = new Set<string>();
  return {
    activity,
    ledger,
    stream: new ConversationStream(ledger),
    request(
      method: string,
      path: string,
      contentType?: string,
      body?: string,
      signal?: AbortSignal,
    ) {
      if (shutdown.signal.aborted) {
        return Promise.resolve(json(503, { code: HostErrorCode.HOST_CLOSING }));
      }
      if (isSpeechRoute(method, path)) {
        const combinedSignal = signal
          ? AbortSignal.any([shutdown.signal, signal])
          : shutdown.signal;
        const speechRequest = speechRoutes(
          speechProvider,
          method,
          path,
          contentType,
          body,
          combinedSignal,
        ).then(
          (response) =>
            response ?? json(404, { code: HostErrorCode.ROUTE_NOT_FOUND }),
          () => json(500, { code: HostErrorCode.HOST_ERROR }),
        );
        inFlight.add(speechRequest);
        void speechRequest.then(() => inFlight.delete(speechRequest));
        return speechRequest;
      }
      if (
        path === '/api/conversations' ||
        path.startsWith('/api/conversations?') ||
        path.startsWith('/api/conversations/')
      ) {
        return Promise.resolve()
          .then(() =>
            conversationRoutes(conversations, method, path, contentType, body),
          )
          .catch(() =>
            conversations.failure(500, ConversationErrorCode.STORAGE),
          );
      }
      const [, taskId, action] = TASK_PATH.exec(path) ?? [];
      const command =
        method === 'POST' &&
        contentType === 'application/json' &&
        (path === '/api/tasks' || action === 'revise')
          ? parseBody(
              body,
              z.object({
                runRequestId: z.uuid().optional(),
                draftId: z.uuid().optional(),
              }),
            )
          : undefined;
      const requestId = command?.runRequestId;
      const draftId = command?.draftId;
      const fingerprint = createHash('sha256')
        .update(path + '\n' + (body ?? ''))
        .digest('hex');
      if (requestId) {
        const active = activeRequests.get(requestId);
        if (active) {
          return active.fingerprint === fingerprint
            ? active.request
            : Promise.resolve(json(409, { code: HostErrorCode.INVALID_TASK }));
        }
        const stored = tasks.runResult(requestId);
        if (stored) {
          return Promise.resolve(
            stored.fingerprint === fingerprint
              ? {
                  status: Number(stored.status),
                  contentType: 'application/json; charset=utf-8',
                  body: String(stored.body),
                }
              : json(409, { code: HostErrorCode.INVALID_TASK }),
          );
        }
      }
      if (draftId && activeDrafts.has(draftId)) {
        return Promise.resolve(json(409, { code: HostErrorCode.TASK_RUNNING }));
      }
      const operation =
        method === 'POST' &&
        taskId &&
        (action === 'revise' ||
          action === 'direct' ||
          action === 'verify' ||
          action === 'approve' ||
          action === 'resume-delivery' ||
          action === 'withdraw-delivery')
          ? { taskId, action }
          : undefined;
      if (operation) {
        const active = taskOperations.get(operation.taskId);
        if (active) {
          const code =
            active === 'verify' && operation.action === 'verify'
              ? HostErrorCode.VERIFICATION_RUNNING
              : active === 'revise' || active === 'verify'
                ? HostErrorCode.TASK_RUNNING
                : HostErrorCode.DELIVERY_IN_PROGRESS;
          return Promise.resolve(json(409, { code }));
        }
        taskOperations.set(operation.taskId, operation.action);
      }
      if (draftId) {
        activeDrafts.add(draftId);
      }
      const request = taskService
        .dispatch(method, path, contentType, body)
        .then((response) => {
          if (action === 'review' && taskId && response.status === 200) {
            ledger.refreshBinding(taskId);
          }
          if (
            requestId &&
            (response.status === 200 || response.status === 201)
          ) {
            tasks.saveResult(
              requestId,
              fingerprint,
              response.status,
              response.body,
            );
          }
          return response;
        })
        .catch(() => json(500, { code: HostErrorCode.HOST_ERROR }))
        .finally(() => {
          if (requestId) {
            activeRequests.delete(requestId);
          }
          if (draftId) {
            activeDrafts.delete(draftId);
          }
          if (operation) {
            taskOperations.delete(operation.taskId);
          }
        });
      if (requestId) {
        activeRequests.set(requestId, { fingerprint, request });
      }
      inFlight.add(request);
      void request.then(() => inFlight.delete(request));
      return request;
    },
    async close() {
      shutdown.abort();
      await Promise.allSettled(inFlight);
      await speechProvider.dispose().catch(() => {});
      intents.close();
      tasks.close();
      activity.close();
    },
  };
}
