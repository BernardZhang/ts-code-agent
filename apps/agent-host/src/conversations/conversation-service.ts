import {
  actionCommand,
  changeEvidence,
  directEvidence,
  reviewEvidence,
} from './conversation-actions.js';
import { TurnObserver } from './turn-observer.js';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  HostErrorCode,
  ExecutionMode,
  TaskTurnKind,
  DirectCheckpointStatus,
  DirectValidationStatus,
  IntentStatus,
} from '../ui-contract.js';
import { validateRoot } from '../directory-path.js';
import { WorkspaceAccessError, type ResolvedWorkspace } from '../workspace.js';
import type { TaskStateStore } from '../task-state.js';
import { json, type createTaskService } from '../task-service.js';
import type { ConversationLedger } from './conversation-ledger.js';
import {
  ActionKind,
  type ActionInput,
  CONVERSATION_CONTRACT_VERSION,
  ConversationEventKind,
  ConversationErrorCode,
  TurnStatus,
  TurnIntent,
  TurnItemKind,
  TurnItemStatus,
  turnReceiptSchema,
  turnSchema,
  type Conversation,
  type Turn,
  type CreateConversationInput,
  type StartTurnInput,
  type TurnItem,
  type ConversationSnapshot,
} from './contract.js';

const digest = (path: string, input: object) =>
  createHash('sha256')
    .update(JSON.stringify([path, input]))
    .digest('hex');
const resultSchema = z.object({
  reply: z.string().optional(),
  taskId: z.string().optional(),
  detail: z.string().optional(),
  code: z.string().optional(),
  inputTokens: z.array(z.number().nullable()).optional(),
});

export function createConversationService(
  ledger: ConversationLedger,
  tasks: TaskStateStore,
  intents: import('../delivery-intents.js').DeliveryIntentStore,
  dispatch: ReturnType<typeof createTaskService>,
  workspace:
    | (() => ResolvedWorkspace | WorkspaceAccessError | undefined)
    | undefined,
  inFlight: Set<Promise<unknown>>,
) {
  const running = new Map<string, AbortController>();
  function valid(input: CreateConversationInput) {
    const root = input.projectId
      ? tasks.project(input.projectId)?.workspace
      : workspace?.();
    if (
      !root ||
      root instanceof WorkspaceAccessError ||
      root.identity !== input.workspaceIdentity
    ) {
      return false;
    }
    if (
      input.projectId &&
      tasks.getProjectExecutionConfig(input.projectId).configRevision !==
        input.configRevision
    ) {
      return false;
    }
    try {
      validateRoot(root);
      return true;
    } catch {
      return false;
    }
  }
  function failure(
    status: number,
    code: ConversationErrorCode,
    conversation?: Conversation,
  ) {
    return json(status, {
      code,
      detail: code,
      activeTurnId: conversation?.active?.turnId ?? null,
      current: conversation?.current ?? null,
    });
  }
  function read(id: string, before?: number) {
    const snapshot = ledger.find(id, before);
    return snapshot
      ? {
          ...snapshot,
          conversation: {
            ...snapshot.conversation,
            writable: valid(snapshot.conversation),
          },
        }
      : undefined;
  }
  function create(input: CreateConversationInput) {
    const hash = digest('/conversations', input);
    const existing = ledger.creationDigest(input.conversationId);
    if (existing) {
      return existing === hash
        ? json(200, read(input.conversationId)?.conversation)
        : failure(409, ConversationErrorCode.REQUEST_CONFLICT);
    }
    if (!valid(input)) {
      return failure(409, ConversationErrorCode.STALE_BINDING);
    }
    const conversation: Conversation = {
      ...input,
      title: '新会话',
      updatedAt: Date.now(),
      current: null,
      active: null,
      writable: true,
    };
    ledger.transaction(() => ledger.create(conversation, randomUUID(), hash));
    return json(201, conversation);
  }
  function receipt(requestId: string, hash: string) {
    const existing = ledger.receipt(requestId);
    if (!existing) {
      return;
    }
    return existing.digest === hash
      ? json(
          202,
          turnReceiptSchema.parse(JSON.parse(String(existing.receiptJson))),
        )
      : failure(409, ConversationErrorCode.REQUEST_CONFLICT);
  }
  function publish(
    snapshot: ConversationSnapshot,
    turn: Turn,
    items: TurnItem[],
    start: boolean,
    hash?: string,
    requestId = turn.requestId,
  ) {
    const conversationId = snapshot.conversation.conversationId;
    let seq = snapshot.seq;
    const conversation = {
      ...snapshot.conversation,
      updatedAt: Date.now(),
      active:
        start || turn.status === TurnStatus.WAITING_AUTHORIZATION
          ? { turnId: turn.turnId, status: turn.status }
          : null,
    };
    const base = {
      conversationId,
      turnId: turn.turnId,
      at: conversation.updatedAt,
      version: CONVERSATION_CONTRACT_VERSION,
    };
    return ledger.transaction((tx) => {
      if (start) {
        ledger.append(tx, {
          ...base,
          seq: ++seq,
          kind: ConversationEventKind.TURN_STARTED,
          payload: { turn, conversation },
        });
      }
      for (const item of items) {
        ledger.append(tx, {
          ...base,
          seq: ++seq,
          kind:
            item.status === TurnItemStatus.WAITING
              ? ConversationEventKind.ITEM_STARTED
              : ConversationEventKind.ITEM_COMPLETED,
          itemId: item.itemId,
          payload: item,
        });
      }
      if (!start) {
        ledger.append(tx, {
          ...base,
          seq: ++seq,
          kind:
            turn.status === TurnStatus.WAITING_AUTHORIZATION ||
            turn.status === TurnStatus.RUNNING
              ? ConversationEventKind.TURN_UPDATED
              : ConversationEventKind.TURN_FINISHED,
          payload: { turn, conversation },
        });
      }
      const result = {
        conversationId,
        turnId: turn.turnId,
        requestId,
        status: turn.status,
        seq,
      };
      if (hash) {
        tx.prepare('INSERT INTO conversation_requests VALUES(?,?,?,?,?)').run(
          requestId,
          conversationId,
          turn.turnId,
          hash,
          JSON.stringify(result),
        );
      }
      return result;
    });
  }
  async function execute(
    snapshot: ConversationSnapshot,
    turn: Turn,
    input: StartTurnInput,
    controller: AbortController,
  ) {
    const id = snapshot.conversation.conversationId;
    const previous = turn.binding;
    const previousTree = previous
      ? tasks.read(previous.taskId).snapshot.tree
      : undefined;
    const history = snapshot.turns.flatMap((t) => {
      const user = t.items.find((item) => item.kind === TurnItemKind.USER);
      const answer = t.items.find(
        (item) => item.kind === TurnItemKind.ASSISTANT && item.data.final,
      );
      if (
        t.status !== TurnStatus.COMPLETED ||
        user?.kind !== TurnItemKind.USER ||
        answer?.kind !== TurnItemKind.ASSISTANT
      ) {
        return [];
      }
      return [
        {
          revision: t.binding?.revision ?? null,
          kind: TaskTurnKind.CLARIFICATION,
          text: user.data.text,
          reply: answer.data.text,
          turnChanges: [],
        },
      ];
    });
    const body = {
      ...(previous
        ? { revision: previous.revision, feedback: input.text }
        : {
            goal: input.text,
            ...(snapshot.conversation.projectId
              ? { projectId: snapshot.conversation.projectId }
              : {}),
          }),
      ...(input.model ? { model: input.model } : {}),
      runRequestId: input.requestId,
    };
    const observer = new TurnObserver(ledger, id, turn.turnId);
    const items: TurnItem[] = [];
    let status = TurnStatus.FAILED;
    let binding = previous;
    try {
      const result = await dispatch(
        'POST',
        previous ? '/api/tasks/' + previous.taskId + '/revise' : '/api/tasks',
        'application/json',
        JSON.stringify(body),
        {
          observer: {
            onEvent: observer.onEvent,
            onToolTarget: observer.onToolTarget,
            references: input.references,
          },
          signal: controller.signal,
          conversation: snapshot.conversation,
          bind: (taskId) => ledger.bind(id, taskId),
          session: history.length
            ? { initialGoal: history[0]!.text, turns: history }
            : undefined,
        },
      );
      const data = resultSchema.parse(JSON.parse(result.body));
      if (result.status === 200 && data.reply) {
        items.push({
          itemId: randomUUID(),
          ordinal: 2,
          kind: TurnItemKind.ASSISTANT,
          status: TurnItemStatus.SUCCEEDED,
          data: {
            runId: turn.turnId,
            step: 1,
            text: data.reply,
            final: true,
            truncated: false,
            inputTokens: data.inputTokens?.at(-1) ?? null,
            outputTokens: null,
          },
        });
        status = TurnStatus.COMPLETED;
      } else if (result.status === 201 && data.taskId) {
        const task = tasks.read(data.taskId);
        binding = {
          taskId: data.taskId,
          revision: task.snapshot.revision,
          candidateId: task.snapshot.candidateId,
        };
        status = TurnStatus.COMPLETED;
        const direct =
          snapshot.conversation.executionMode === ExecutionMode.DIRECT;
        if (direct) {
          items.push(...directEvidence(tasks, binding, []));
        }
        try {
          items.unshift(await changeEvidence(tasks, binding, previousTree));
        } catch {
          items.push({
            itemId: randomUUID(),
            ordinal: 1,
            kind: TurnItemKind.ERROR,
            status: TurnItemStatus.FAILED,
            data: {
              code: HostErrorCode.REVIEW_ARTIFACT_CHANGED,
              detail: '候选差异暂不可用',
            },
          });
        }
        if (items.some((item) => item.status === TurnItemStatus.WAITING)) {
          status = TurnStatus.WAITING_AUTHORIZATION;
        } else if (
          items.some(
            (item) =>
              item.kind === TurnItemKind.WRITE &&
              item.status === TurnItemStatus.FAILED,
          )
        ) {
          status = TurnStatus.FAILED;
        }
      } else if (!controller.signal.aborted) {
        items.push({
          itemId: randomUUID(),
          ordinal: 2,
          kind: TurnItemKind.ERROR,
          status: TurnItemStatus.FAILED,
          data: {
            code: data.code ?? HostErrorCode.HOST_ERROR,
            detail: data.detail ?? '执行失败',
          },
        });
      }
    } catch {
      items.push({
        itemId: randomUUID(),
        ordinal: 2,
        kind: TurnItemKind.ERROR,
        status: TurnItemStatus.FAILED,
        data: { code: HostErrorCode.HOST_ERROR, detail: '执行失败' },
      });
    }
    if (controller.signal.aborted && status !== TurnStatus.COMPLETED) {
      status = TurnStatus.CANCELLED;
    }
    const reply = items.find((item) => item.kind === TurnItemKind.ASSISTANT);
    const result = observer.finish(
      status === TurnStatus.COMPLETED ||
        status === TurnStatus.WAITING_AUTHORIZATION
        ? TurnItemStatus.SUCCEEDED
        : status === TurnStatus.CANCELLED
          ? TurnItemStatus.CANCELLED
          : TurnItemStatus.FAILED,
      reply?.kind === TurnItemKind.ASSISTANT ? reply.data.text : undefined,
    );
    if (result.hasFinal) {
      items.length = 0;
    }
    items.forEach((item, index) => {
      item.ordinal = result.ordinal + index;
    });
    const current = ledger.snapshot(id);
    publish(
      current,
      {
        ...turn,
        status,
        binding,
        finishedAt:
          status === TurnStatus.WAITING_AUTHORIZATION ? null : Date.now(),
      },
      items,
      false,
    );
  }
  function start(id: string, input: StartTurnInput) {
    const hash = digest(id + '/turns', input);
    const prior = receipt(input.requestId, hash);
    if (prior) {
      return prior;
    }
    const snapshot = read(id);
    if (!snapshot) {
      return failure(404, ConversationErrorCode.NOT_FOUND);
    }
    const { conversation } = snapshot;
    if (!conversation.writable) {
      return failure(409, ConversationErrorCode.STALE_BINDING, conversation);
    }
    if (conversation.active) {
      return failure(409, ConversationErrorCode.BUSY, conversation);
    }
    if (
      JSON.stringify(input.expected) !== JSON.stringify(conversation.current)
    ) {
      return failure(409, ConversationErrorCode.STALE_REVISION, conversation);
    }

    const taskId = conversation.current?.taskId;
    const checkpoint = taskId
      ? tasks.latestDirectCheckpoint(taskId)
      : undefined;
    const delivery = taskId ? intents.latest(taskId) : undefined;
    const closed =
      checkpoint?.status === DirectCheckpointStatus.UNDONE ||
      delivery?.status === IntentStatus.PUBLISHED;
    if (
      checkpoint?.status === DirectCheckpointStatus.PENDING ||
      checkpoint?.status === DirectCheckpointStatus.CONFLICT ||
      delivery?.status === IntentStatus.PENDING ||
      delivery?.status === IntentStatus.CONFLICT
    ) {
      return failure(409, ConversationErrorCode.BUSY, conversation);
    }
    if (closed && input.intent === TurnIntent.REVISE) {
      return failure(409, ConversationErrorCode.STALE_REVISION, conversation);
    }
    const turn: Turn = {
      turnId: randomUUID(),
      requestId: input.requestId,
      ordinal: (snapshot.turns.at(-1)?.ordinal ?? 0) + 1,
      intent: input.intent,
      status: TurnStatus.RUNNING,
      binding:
        closed || input.intent === TurnIntent.NEW_TASK
          ? null
          : conversation.current,
      model: input.model,
      startedAt: Date.now(),
      finishedAt: null,
      sourceItemId: null,
    };
    if (turn.ordinal === 1) {
      conversation.title = Array.from(input.text).slice(0, 80).join('');
    }
    const result = publish(
      snapshot,
      turn,
      [
        {
          itemId: randomUUID(),
          ordinal: 1,
          kind: TurnItemKind.USER,
          status: TurnItemStatus.SUCCEEDED,
          data: { text: input.text, references: input.references },
        },
      ],
      true,
      hash,
    );
    const controller = new AbortController();
    running.set(turn.turnId, controller);
    const job = execute(snapshot, turn, input, controller).finally(() => {
      running.delete(turn.turnId);
      inFlight.delete(job);
    });
    inFlight.add(job);
    void job.catch(() => controller.abort());
    return json(202, result);
  }
  function action(id: string, sourceTurnId: string, input: ActionInput) {
    const hash = digest(id + '/' + sourceTurnId + '/actions', input);
    const prior = receipt(input.requestId, hash);
    if (prior) {
      return prior;
    }
    const snapshot = read(id);
    if (!snapshot) {
      return failure(404, ConversationErrorCode.NOT_FOUND);
    }
    const { conversation } = snapshot;
    if (!conversation.writable) {
      return failure(409, ConversationErrorCode.STALE_BINDING, conversation);
    }
    const source = ledger.turn(id, sourceTurnId);
    const item = source?.items.find(
      (entry) => entry.itemId === input.sourceItemId,
    );
    if (!source || !item) {
      return failure(404, ConversationErrorCode.NOT_FOUND);
    }
    if (
      JSON.stringify(input.expected) !== JSON.stringify(conversation.current)
    ) {
      return failure(409, ConversationErrorCode.STALE_REVISION, conversation);
    }
    const resume =
      input.kind === ActionKind.AUTHORIZE || input.kind === ActionKind.DECLINE;
    if (
      resume
        ? conversation.active?.turnId !== sourceTurnId ||
          source.status !== TurnStatus.WAITING_AUTHORIZATION
        : conversation.active !== null
    ) {
      return failure(409, ConversationErrorCode.BUSY, conversation);
    }
    const command = actionCommand(input, item, tasks, intents);
    if (!command) {
      return failure(409, ConversationErrorCode.EXPIRED, conversation);
    }
    const turn: Turn = resume
      ? { ...turnSchema.strip().parse(source), status: TurnStatus.RUNNING }
      : {
          turnId: randomUUID(),
          ordinal: (snapshot.turns.at(-1)?.ordinal ?? 0) + 1,
          requestId: input.requestId,
          intent: TurnIntent.ACTION,
          status: TurnStatus.RUNNING,
          binding: input.expected,
          model: null,
          startedAt: Date.now(),
          finishedAt: null,
          sourceItemId: item.itemId,
        };
    const { taskId } = input.expected;
    const checkpoint = tasks.latestDirectCheckpoint(taskId);
    const undo =
      input.kind === ActionKind.UNDO && checkpoint
        ? tasks.undoGroup(checkpoint)
        : null;
    if (input.kind === ActionKind.UNDO && !undo) {
      return failure(409, ConversationErrorCode.STALE_BINDING, conversation);
    }
    const accepted = publish(
      snapshot,
      turn,
      [],
      !resume,
      hash,
      input.requestId,
    );
    const controller = new AbortController();
    running.set(turn.turnId, controller);
    const job = (async () => {
      const items: TurnItem[] = [];
      let status = TurnStatus.FAILED;
      let binding = input.expected;
      try {
        const response = await dispatch(
          'POST',
          command.path,
          'application/json',
          JSON.stringify(command.body),
          {
            conversation,
            signal: controller.signal,
            session: undefined,
            bind: () => {},
          },
        );
        const data = resultSchema.parse(JSON.parse(response.body));
        const task = tasks.read(taskId);
        binding = {
          taskId,
          revision: task.snapshot.revision,
          candidateId: task.snapshot.candidateId,
        };
        status =
          response.status === 200 ? TurnStatus.COMPLETED : TurnStatus.FAILED;
        if (resume && item.kind === TurnItemKind.AUTHORIZATION) {
          items.push({
            ...item,
            status:
              status === TurnStatus.FAILED
                ? TurnItemStatus.EXPIRED
                : input.kind === ActionKind.DECLINE
                  ? TurnItemStatus.DECLINED
                  : TurnItemStatus.SUCCEEDED,
            data: {
              ...item.data,
              scope: input.kind === ActionKind.AUTHORIZE ? input.scope : null,
            },
          });
        }
        if (undo) {
          const result = z
            .object({
              writtenPaths: z.array(z.string()),
              conflictPath: z.string().nullable(),
            })
            .safeParse(JSON.parse(response.body));
          if (result.success) {
            items.push({
              itemId: randomUUID(),
              ordinal: 1,
              kind: TurnItemKind.UNDO,
              status:
                status === TurnStatus.COMPLETED
                  ? TurnItemStatus.SUCCEEDED
                  : TurnItemStatus.FAILED,
              data: {
                ...binding,
                checkpointIds: undo.map((record) => record.checkpointId),
                restoredPaths: result.data.writtenPaths,
                conflictPath: result.data.conflictPath,
              },
            });
          }
        } else if (conversation.executionMode === ExecutionMode.DIRECT) {
          const known = snapshot.turns.flatMap((t) => t.items);
          items.push(...directEvidence(tasks, binding, known));
        } else {
          items.push(...reviewEvidence(tasks, intents, binding, input));
        }
        if (status === TurnStatus.FAILED) {
          items.push({
            itemId: randomUUID(),
            ordinal: 1,
            kind: TurnItemKind.ERROR,
            status: TurnItemStatus.FAILED,
            data: {
              code: data.code ?? HostErrorCode.HOST_ERROR,
              detail: data.detail ?? '操作失败',
            },
          });
        }
      } catch {
        items.push({
          itemId: randomUUID(),
          ordinal: 1,
          kind: TurnItemKind.ERROR,
          status: TurnItemStatus.FAILED,
          data: { code: HostErrorCode.HOST_ERROR, detail: '操作失败' },
        });
      }
      if (controller.signal.aborted && status === TurnStatus.FAILED) {
        status = TurnStatus.CANCELLED;
      }
      if (items.some((entry) => entry.status === TurnItemStatus.WAITING)) {
        status = TurnStatus.WAITING_AUTHORIZATION;
      }
      let ordinal = resume ? source.items.length : 0;
      for (const entry of items) {
        if (entry.itemId !== item.itemId) {
          entry.ordinal = ++ordinal;
        }
      }
      publish(
        ledger.snapshot(id),
        {
          ...turn,
          status,
          binding,
          finishedAt:
            status === TurnStatus.WAITING_AUTHORIZATION ? null : Date.now(),
        },
        items,
        false,
      );
    })().finally(() => {
      running.delete(turn.turnId);
      inFlight.delete(job);
    });
    inFlight.add(job);
    void job.catch(() => controller.abort());
    return json(202, accepted);
  }
  function cancel(id: string, turnId: string, requestId: string) {
    const hash = digest(id + '/' + turnId + '/cancel', { requestId });
    const prior = receipt(requestId, hash);
    if (prior) {
      return prior;
    }
    const snapshot = read(id);
    const turn = ledger.turn(id, turnId);
    if (!snapshot || !turn) {
      return failure(404, ConversationErrorCode.NOT_FOUND);
    }
    const controller = running.get(turnId);
    const result = {
      conversationId: id,
      turnId,
      requestId,
      status: turn.status,
      seq: snapshot.seq,
    };
    ledger.transaction((tx) =>
      tx
        .prepare('INSERT INTO conversation_requests VALUES(?,?,?,?,?)')
        .run(requestId, id, turnId, hash, JSON.stringify(result)),
    );
    if (turn.status === TurnStatus.WAITING_AUTHORIZATION && turn.binding) {
      const report = tasks.getDirectValidationReport(turn.binding.taskId);
      const item = turn.items.find(
        (entry) =>
          entry.kind === TurnItemKind.AUTHORIZATION &&
          entry.status === TurnItemStatus.WAITING,
      );
      if (report && item) {
        tasks.saveDirectValidationReport({
          ...report,
          status: DirectValidationStatus.IDLE,
          challenge: null,
          summary: '已取消验证',
          updatedAt: Date.now(),
        });
        publish(
          snapshot,
          {
            ...turnSchema.strip().parse(turn),
            status: TurnStatus.CANCELLED,
            finishedAt: Date.now(),
          },
          [{ ...item, status: TurnItemStatus.CANCELLED }],
          false,
        );
        return json(202, result);
      }
    }
    controller?.abort();
    return json(controller ? 202 : 200, result);
  }
  function list(cursor?: string) {
    const page = ledger.list(cursor);
    return {
      ...page,
      conversations: page.conversations.map((c) => ({
        ...c,
        writable: valid(c),
      })),
    };
  }
  return { create, read, start, cancel, failure, list, action };
}
