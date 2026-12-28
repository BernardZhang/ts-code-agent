import { z } from 'zod';
import {
  directArgvSchema,
  directChallengeSchema,
  ExecutionMode,
  GrantScope,
  idSchema,
  inputTokensSchema,
  IntentStatus,
  oidSchema,
  revisionSchema,
  utf8ByteLength,
  ValidationChannel,
} from '../shared-contract.js';
import { ChangeKind } from '../workspace-contract.js';

export const CONVERSATION_CONTRACT_VERSION = 1 as const;
export const CONVERSATION_TEXT_BYTE_LIMIT = 32 * 1024;
export const CONVERSATION_ASSISTANT_SEGMENT_BYTE_LIMIT = 64 * 1024;
export const CONVERSATION_MAX_REFERENCES = 8;
export const CONVERSATION_REFERENCE_PAGE_LIMIT = 50;
export const CONVERSATION_LIST_PAGE_LIMIT = 50;
export const CONVERSATION_SNAPSHOT_TURN_LIMIT = 20;
export const CONVERSATION_EVENT_BATCH_LIMIT = 100;
export const CONVERSATION_MODEL_LENGTH_LIMIT = 256;

export enum TurnStatus {
  RUNNING = 'running',
  WAITING_AUTHORIZATION = 'waiting_authorization',
  COMPLETED = 'completed',
  FAILED = 'failed',
  CANCELLED = 'cancelled',
  INTERRUPTED = 'interrupted',
}

export enum TurnItemKind {
  USER = 'user',
  ASSISTANT = 'assistant',
  TOOL = 'tool',
  CHANGE = 'change',
  WRITE = 'write',
  VALIDATION = 'validation',
  AUTHORIZATION = 'authorization',
  DELIVERY = 'delivery',
  UNDO = 'undo',
  ERROR = 'error',
  LEGACY = 'legacy',
}

export enum TurnItemStatus {
  RUNNING = 'running',
  WAITING = 'waiting',
  SUCCEEDED = 'succeeded',
  FAILED = 'failed',
  CANCELLED = 'cancelled',
  INTERRUPTED = 'interrupted',
  DECLINED = 'declined',
  EXPIRED = 'expired',
}

export enum ConversationEventKind {
  TURN_STARTED = 'turn_started',
  TURN_UPDATED = 'turn_updated',
  TURN_FINISHED = 'turn_finished',
  ITEM_STARTED = 'item_started',
  ITEM_DELTA = 'item_delta',
  ITEM_COMPLETED = 'item_completed',
}

export enum TurnIntent {
  AUTO = 'auto',
  NEW_TASK = 'new_task',
  REVISE = 'revise',
  ACTION = 'action',
  LEGACY = 'legacy',
}

export enum ActionKind {
  AUTHORIZE = 'authorize',
  DECLINE = 'decline',
  VERIFY = 'verify',
  UNDO = 'undo',
  APPROVE = 'approve',
  RESUME = 'resume',
  RESUME_DELIVERY = 'resume_delivery',
  WITHDRAW_DELIVERY = 'withdraw_delivery',
}

export enum FrameKind {
  EVENTS = 'events',
  RESYNC = 'resync',
  LIST_CHANGED = 'list_changed',
}

export enum ConversationErrorCode {
  INVALID = 'invalid',
  NOT_FOUND = 'not_found',
  BUSY = 'busy',
  REQUEST_CONFLICT = 'request_conflict',
  STALE_BINDING = 'stale_binding',
  STALE_REVISION = 'stale_revision',
  EXPIRED = 'expired',
  UNAVAILABLE = 'unavailable',
  TOO_LARGE = 'too_large',
  STORAGE = 'storage',
}

const uuidSchema = z.uuid();
const ordinalSchema = z.number().int().min(1);
const seqSchema = z.number().int().nonnegative();
const eventSeqSchema = z.number().int().min(1);
const timestampSchema = z.number().int().nonnegative();
const patchDigestSchema = z.string().regex(/^[a-f0-9]{64}$/u);

function isValidRelativeReferencePath(path: string): boolean {
  if (
    path.length === 0 ||
    path.length > 4096 ||
    path.includes('\0') ||
    path.includes('\\') ||
    path.startsWith('/')
  ) {
    return false;
  }
  const segments = path.split('/');
  return segments.every(
    (segment) => segment.length > 0 && segment !== '.' && segment !== '..',
  );
}

const relativePathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine(isValidRelativeReferencePath, {
    message: 'Path must be a normalized relative path.',
  });

const uniqueReferencesSchema = z
  .array(relativePathSchema)
  .max(CONVERSATION_MAX_REFERENCES)
  .refine((refs) => new Set(refs).size === refs.length, {
    message: 'References must be unique.',
  });

const conversationTextSchema = z
  .string()
  .refine((value) => value.trim().length > 0, {
    message: 'Text must not be empty.',
  })
  .refine((value) => utf8ByteLength(value) <= CONVERSATION_TEXT_BYTE_LIMIT, {
    message: `Text exceeds ${CONVERSATION_TEXT_BYTE_LIMIT} UTF-8 bytes.`,
  });

const assistantTextSchema = z
  .string()
  .refine(
    (value) =>
      utf8ByteLength(value) <= CONVERSATION_ASSISTANT_SEGMENT_BYTE_LIMIT,
    {
      message: `Assistant segment exceeds ${CONVERSATION_ASSISTANT_SEGMENT_BYTE_LIMIT} UTF-8 bytes.`,
    },
  );

const modelNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(CONVERSATION_MODEL_LENGTH_LIMIT)
  .nullable();

export const bindingSchema = z.strictObject({
  taskId: idSchema,
  revision: revisionSchema,
  candidateId: idSchema,
});

export type Binding = z.infer<typeof bindingSchema>;

export const conversationSchema = z.strictObject({
  conversationId: uuidSchema,
  projectId: uuidSchema.nullable(),
  workspaceIdentity: z.string().min(1).max(512),
  executionMode: z.enum(ExecutionMode),
  configRevision: revisionSchema,
  title: z.string().min(1).max(200),
  updatedAt: timestampSchema,
  current: bindingSchema.nullable(),
  active: z
    .strictObject({
      turnId: uuidSchema,
      status: z.enum(TurnStatus),
    })
    .nullable(),
  writable: z.boolean(),
});

export type Conversation = z.infer<typeof conversationSchema>;

export const turnSchema = z.strictObject({
  turnId: uuidSchema,
  ordinal: ordinalSchema,
  requestId: uuidSchema,
  intent: z.enum(TurnIntent),
  status: z.enum(TurnStatus),
  binding: bindingSchema.nullable(),
  model: modelNameSchema,
  startedAt: timestampSchema.nullable(),
  finishedAt: timestampSchema.nullable(),
  sourceItemId: uuidSchema.nullable(),
});

export type Turn = z.infer<typeof turnSchema>;

export const fileChangeSchema = z.strictObject({
  path: relativePathSchema,
  kind: z.enum(ChangeKind),
  added: z.number().int().nonnegative().nullable(),
  removed: z.number().int().nonnegative().nullable(),
});

export type FileChange = z.infer<typeof fileChangeSchema>;

const baseItemFields = {
  itemId: uuidSchema,
  ordinal: ordinalSchema,
  status: z.enum(TurnItemStatus),
};

export const userItemDataSchema = z.strictObject({
  text: conversationTextSchema,
  references: uniqueReferencesSchema,
});

export const assistantItemDataSchema = z.strictObject({
  runId: idSchema,
  step: z.number().int().min(1),
  text: assistantTextSchema,
  final: z.boolean(),
  truncated: z.boolean(),
  inputTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
});

export const toolItemDataSchema = z.strictObject({
  runId: idSchema,
  toolCallId: idSchema,
  name: z.string().min(1).max(128),
  paths: z.array(relativePathSchema).max(64),
  count: z.number().int().nonnegative().nullable(),
  elapsedMs: z.number().int().nonnegative().nullable(),
  errorCode: z.string().min(1).max(128).nullable(),
});

export const changeItemDataSchema = z.strictObject({
  taskId: idSchema,
  revision: revisionSchema,
  candidateId: idSchema,
  beforeTree: oidSchema,
  afterTree: oidSchema,
  files: z.array(fileChangeSchema),
});

export const writeItemDataSchema = z.strictObject({
  taskId: idSchema,
  revision: revisionSchema,
  candidateId: idSchema,
  checkpointId: idSchema,
  writtenPaths: z.array(relativePathSchema),
  conflictPath: relativePathSchema.nullable(),
});

export const validationItemDataSchema = z.strictObject({
  taskId: idSchema,
  revision: revisionSchema,
  candidateId: idSchema,
  attemptId: idSchema,
  checkpointId: idSchema.nullable(),
  channel: z.enum(ValidationChannel),
  argv: z.union([directArgvSchema, z.tuple([])]),
  exitCode: z.number().int().nullable(),
  elapsedMs: z.number().int().nonnegative().nullable(),
  summary: z.string().max(4096),
  truncated: z.boolean(),
});

export const authorizationItemDataSchema = z.strictObject({
  taskId: idSchema,
  revision: revisionSchema,
  candidateId: idSchema,
  challenge: directChallengeSchema,
  checkpointId: idSchema,
  attemptId: idSchema,
  scope: z.enum(GrantScope).nullable(),
});

export const deliveryItemDataSchema = z.strictObject({
  taskId: idSchema,
  revision: revisionSchema,
  candidateId: idSchema,
  deliveryId: idSchema,
  status: z.enum(IntentStatus),
});

export const undoItemDataSchema = z.strictObject({
  taskId: idSchema,
  revision: revisionSchema,
  candidateId: idSchema,
  checkpointIds: z.array(idSchema).min(1),
  restoredPaths: z.array(relativePathSchema),
  conflictPath: relativePathSchema.nullable(),
});

export const errorItemDataSchema = z.strictObject({
  code: z.string().min(1).max(128),
  detail: z.string().max(8192),
});

export const legacyItemDataSchema = z.strictObject({
  text: z.string().max(CONVERSATION_TEXT_BYTE_LIMIT).nullable(),
  binding: bindingSchema.nullable(),
  inputTokens: inputTokensSchema,
});

export const turnItemSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...baseItemFields,
    kind: z.literal(TurnItemKind.USER),
    data: userItemDataSchema,
  }),
  z.strictObject({
    ...baseItemFields,
    kind: z.literal(TurnItemKind.ASSISTANT),
    data: assistantItemDataSchema,
  }),
  z.strictObject({
    ...baseItemFields,
    kind: z.literal(TurnItemKind.TOOL),
    data: toolItemDataSchema,
  }),
  z.strictObject({
    ...baseItemFields,
    kind: z.literal(TurnItemKind.CHANGE),
    data: changeItemDataSchema,
  }),
  z.strictObject({
    ...baseItemFields,
    kind: z.literal(TurnItemKind.WRITE),
    data: writeItemDataSchema,
  }),
  z.strictObject({
    ...baseItemFields,
    kind: z.literal(TurnItemKind.VALIDATION),
    data: validationItemDataSchema,
  }),
  z.strictObject({
    ...baseItemFields,
    kind: z.literal(TurnItemKind.AUTHORIZATION),
    data: authorizationItemDataSchema,
  }),
  z.strictObject({
    ...baseItemFields,
    kind: z.literal(TurnItemKind.DELIVERY),
    data: deliveryItemDataSchema,
  }),
  z.strictObject({
    ...baseItemFields,
    kind: z.literal(TurnItemKind.UNDO),
    data: undoItemDataSchema,
  }),
  z.strictObject({
    ...baseItemFields,
    kind: z.literal(TurnItemKind.ERROR),
    data: errorItemDataSchema,
  }),
  z.strictObject({
    ...baseItemFields,
    kind: z.literal(TurnItemKind.LEGACY),
    data: legacyItemDataSchema,
  }),
]);

export type TurnItem = z.infer<typeof turnItemSchema>;

const baseEventFields = {
  version: z.literal(CONVERSATION_CONTRACT_VERSION),
  conversationId: uuidSchema,
  seq: eventSeqSchema,
  turnId: uuidSchema,
  at: timestampSchema,
};

const turnEventPayloadSchema = z.strictObject({
  turn: turnSchema,
  conversation: conversationSchema,
});

const itemStartedOrCompletedEventBase = (
  kind:
    | ConversationEventKind.ITEM_STARTED
    | ConversationEventKind.ITEM_COMPLETED,
) =>
  z
    .strictObject({
      ...baseEventFields,
      kind: z.literal(kind),
      itemId: uuidSchema,
      payload: turnItemSchema,
    })
    .refine((event) => event.itemId === event.payload.itemId, {
      message: 'Event itemId must match payload.itemId.',
    });

export const conversationEventSchema = z.union([
  z.strictObject({
    ...baseEventFields,
    kind: z.literal(ConversationEventKind.TURN_STARTED),
    payload: turnEventPayloadSchema,
  }),
  z.strictObject({
    ...baseEventFields,
    kind: z.literal(ConversationEventKind.TURN_UPDATED),
    payload: turnEventPayloadSchema,
  }),
  z.strictObject({
    ...baseEventFields,
    kind: z.literal(ConversationEventKind.TURN_FINISHED),
    payload: turnEventPayloadSchema,
  }),
  itemStartedOrCompletedEventBase(ConversationEventKind.ITEM_STARTED),
  itemStartedOrCompletedEventBase(ConversationEventKind.ITEM_COMPLETED),
  z.strictObject({
    ...baseEventFields,
    kind: z.literal(ConversationEventKind.ITEM_DELTA),
    itemId: uuidSchema,
    payload: z.strictObject({
      text: z
        .string()
        .min(1)
        .refine(
          (value) =>
            utf8ByteLength(value) <= CONVERSATION_ASSISTANT_SEGMENT_BYTE_LIMIT,
          {
            message: 'Delta text exceeds assistant segment limit.',
          },
        ),
    }),
  }),
]);

export type ConversationEvent = z.infer<typeof conversationEventSchema>;

export const conversationFrameSchema = z.union([
  z
    .strictObject({
      hostId: uuidSchema,
      version: z.literal(CONVERSATION_CONTRACT_VERSION),
      kind: z.literal(FrameKind.EVENTS),
      conversationId: uuidSchema,
      streamId: uuidSchema,
      events: z
        .array(conversationEventSchema)
        .max(CONVERSATION_EVENT_BATCH_LIMIT),
    })
    .refine(
      (frame) =>
        frame.events.every(
          (event) => event.conversationId === frame.conversationId,
        ),
      {
        message: 'All frame events must belong to frame.conversationId.',
      },
    ),
  z.strictObject({
    hostId: uuidSchema,
    version: z.literal(CONVERSATION_CONTRACT_VERSION),
    kind: z.literal(FrameKind.RESYNC),
    conversationId: uuidSchema,
    streamId: uuidSchema,
  }),
  z.strictObject({
    hostId: uuidSchema,
    version: z.literal(CONVERSATION_CONTRACT_VERSION),
    kind: z.literal(FrameKind.LIST_CHANGED),
  }),
]);

export type ConversationFrame = z.infer<typeof conversationFrameSchema>;

export const referenceQuerySchema = z.strictObject({
  projectId: uuidSchema.nullable(),
  workspaceIdentity: z.string().min(1).max(512),
  executionMode: z.enum(ExecutionMode),
  expected: bindingSchema.nullable(),
  prefix: z.string().max(4096),
  cursor: z.string().min(1).max(512).nullable(),
});

export type ReferenceQuery = z.infer<typeof referenceQuerySchema>;

export const referencePageSchema = z.strictObject({
  paths: z.array(relativePathSchema).max(CONVERSATION_REFERENCE_PAGE_LIMIT),
  nextCursor: z.string().min(1).max(512).nullable(),
});

export type ReferencePage = z.infer<typeof referencePageSchema>;

export const createConversationInputSchema = z
  .strictObject({
    conversationId: uuidSchema,
    projectId: uuidSchema.nullable(),
    workspaceIdentity: z.string().min(1).max(512),
    executionMode: z.enum(ExecutionMode),
    configRevision: revisionSchema,
  })
  .superRefine((value, ctx) => {
    if (value.projectId === null) {
      if (value.executionMode !== ExecutionMode.ISOLATED_REVIEW) {
        ctx.addIssue({
          code: 'custom',
          path: ['executionMode'],
          message:
            'Conversations without a project must use isolated_review mode.',
        });
      }
      if (value.configRevision !== 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['configRevision'],
          message:
            'Conversations without a project must have configRevision 0.',
        });
      }
    }
  });

export type CreateConversationInput = z.infer<
  typeof createConversationInputSchema
>;

export const startTurnInputSchema = z
  .strictObject({
    requestId: uuidSchema,
    text: conversationTextSchema,
    references: uniqueReferencesSchema,
    model: modelNameSchema,
    intent: z.enum([TurnIntent.AUTO, TurnIntent.NEW_TASK, TurnIntent.REVISE]),
    expected: bindingSchema.nullable(),
  })
  .superRefine((value, ctx) => {
    if (value.intent === TurnIntent.REVISE && value.expected === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['expected'],
        message: 'REVISE intent requires an expected binding.',
      });
    }
  });

export type StartTurnInput = z.infer<typeof startTurnInputSchema>;

const baseActionFields = {
  requestId: uuidSchema,
  sourceItemId: uuidSchema,
  expected: bindingSchema,
};

export const actionInputSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...baseActionFields,
    kind: z.literal(ActionKind.AUTHORIZE),
    challengeId: idSchema,
    scope: z.enum(GrantScope),
  }),
  z.strictObject({
    ...baseActionFields,
    kind: z.literal(ActionKind.DECLINE),
    challengeId: idSchema,
  }),
  z.strictObject({
    ...baseActionFields,
    kind: z.literal(ActionKind.VERIFY),
  }),
  z.strictObject({
    ...baseActionFields,
    kind: z.literal(ActionKind.UNDO),
    checkpointId: idSchema,
  }),
  z.strictObject({
    ...baseActionFields,
    kind: z.literal(ActionKind.RESUME),
    checkpointId: idSchema,
  }),
  z.strictObject({
    ...baseActionFields,
    kind: z.literal(ActionKind.APPROVE),
    patchDigest: patchDigestSchema,
    attemptId: idSchema.nullable(),
    allowUnverified: z.boolean(),
  }),
  z.strictObject({
    ...baseActionFields,
    kind: z.literal(ActionKind.RESUME_DELIVERY),
    deliveryId: idSchema,
  }),
  z.strictObject({
    ...baseActionFields,
    kind: z.literal(ActionKind.WITHDRAW_DELIVERY),
    deliveryId: idSchema,
  }),
]);

export type ActionInput = z.infer<typeof actionInputSchema>;

export const cancelTurnInputSchema = z.strictObject({
  requestId: uuidSchema,
});

export type CancelTurnInput = z.infer<typeof cancelTurnInputSchema>;

export const turnReceiptSchema = z.strictObject({
  conversationId: uuidSchema,
  turnId: uuidSchema,
  requestId: uuidSchema,
  status: z.enum(TurnStatus),
  seq: seqSchema,
});

export type TurnReceipt = z.infer<typeof turnReceiptSchema>;

export const turnWithItemsSchema = turnSchema.extend({
  items: z.array(turnItemSchema),
});

export type TurnWithItems = z.infer<typeof turnWithItemsSchema>;

export const conversationSnapshotSchema = z.strictObject({
  version: z.literal(CONVERSATION_CONTRACT_VERSION),
  hostId: uuidSchema,
  streamId: uuidSchema,
  seq: seqSchema,
  conversation: conversationSchema,
  turns: z.array(turnWithItemsSchema).max(CONVERSATION_SNAPSHOT_TURN_LIMIT),
  nextBefore: ordinalSchema.nullable(),
});

export type ConversationSnapshot = z.infer<typeof conversationSnapshotSchema>;

export const conversationListResponseSchema = z.strictObject({
  conversations: z.array(conversationSchema).max(CONVERSATION_LIST_PAGE_LIMIT),
  nextCursor: z.string().min(1).max(512).nullable(),
});

export type ConversationListResponse = z.infer<
  typeof conversationListResponseSchema
>;

export const conversationFailureSchema = z.strictObject({
  code: z.enum(ConversationErrorCode),
  detail: z.string().max(8192),
  activeTurnId: uuidSchema.nullable(),
  current: bindingSchema.nullable(),
});

export type ConversationFailure = z.infer<typeof conversationFailureSchema>;

export enum DesktopIpcChannel {
  TASK_REQUEST = 'agent:task-request',
  SELECT_WORKSPACE = 'agent:select-workspace',
  STREAM = 'agent:stream',
  STREAM_FRAME = 'agent:stream-frame',
  HOST_OFFLINE = 'agent:host-offline',
}

export enum DesktopStreamCommandType {
  SUBSCRIBE = 'subscribe',
  UNSUBSCRIBE = 'unsubscribe',
  ACK = 'ack',
}

export const streamCursorSchema = z.strictObject({
  conversationId: uuidSchema,
  streamId: uuidSchema,
  afterSeq: seqSchema,
});

export type StreamCursor = z.infer<typeof streamCursorSchema>;
