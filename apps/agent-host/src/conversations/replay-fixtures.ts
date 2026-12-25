import { ExecutionMode } from '../shared-contract.js';
import {
  CONVERSATION_CONTRACT_VERSION,
  ConversationEventKind,
  FrameKind,
  TurnIntent,
  TurnItemKind,
  TurnItemStatus,
  TurnStatus,
  type Binding,
  type Conversation,
  type ConversationEvent,
  type ConversationFrame,
  type ConversationSnapshot,
  type Turn,
} from './contract.js';

export const FIXTURE_HOST_ID = '00000000-0000-4000-8000-000000000001';
export const FIXTURE_STREAM_ID = '00000000-0000-4000-8000-000000000002';
export const FIXTURE_CONVERSATION_ID = '00000000-0000-4000-8000-000000000003';
export const FIXTURE_PROJECT_ID = '00000000-0000-4000-8000-000000000004';
export const FIXTURE_TURN_ID = '00000000-0000-4000-8000-000000000005';
export const FIXTURE_REQUEST_ID = '00000000-0000-4000-8000-000000000006';
export const FIXTURE_ITEM_USER_ID = '00000000-0000-4000-8000-000000000007';
export const FIXTURE_ITEM_ASSISTANT_ID = '00000000-0000-4000-8000-000000000008';

export const FIXTURE_BINDING: Binding = Object.freeze({
  taskId: 'task-fixture-1',
  revision: 1,
  candidateId: 'cand-fixture-1',
});

export const FIXTURE_CONVERSATION: Conversation = Object.freeze({
  conversationId: FIXTURE_CONVERSATION_ID,
  projectId: FIXTURE_PROJECT_ID,
  workspaceIdentity: 'git:fixture-repo',
  executionMode: ExecutionMode.ISOLATED_REVIEW,
  configRevision: 1,
  title: '解释当前目录结构',
  updatedAt: 1700000000000,
  current: null,
  active: null,
  writable: true,
});

export const FIXTURE_TURN: Turn = Object.freeze({
  turnId: FIXTURE_TURN_ID,
  ordinal: 1,
  requestId: FIXTURE_REQUEST_ID,
  intent: TurnIntent.AUTO,
  status: TurnStatus.RUNNING,
  binding: null,
  model: 'qwen2.5-coder:7b',
  startedAt: 1700000000100,
  finishedAt: null,
  sourceItemId: null,
});

const RUNNING_CONVERSATION: Conversation = Object.freeze({
  ...FIXTURE_CONVERSATION,
  updatedAt: 1700000000100,
  active: { turnId: FIXTURE_TURN_ID, status: TurnStatus.RUNNING },
});

const COMPLETED_TURN: Turn = Object.freeze({
  ...FIXTURE_TURN,
  status: TurnStatus.COMPLETED,
  finishedAt: 1700000000500,
});

const COMPLETED_CONVERSATION: Conversation = Object.freeze({
  ...FIXTURE_CONVERSATION,
  updatedAt: 1700000000500,
  active: null,
});

const USER_ITEM = Object.freeze({
  itemId: FIXTURE_ITEM_USER_ID,
  ordinal: 1,
  status: TurnItemStatus.SUCCEEDED,
  kind: TurnItemKind.USER as const,
  data: Object.freeze({
    text: '解释当前目录结构',
    references: Object.freeze(['README.md']) as string[],
  }),
});

const ASSISTANT_STARTED_ITEM = Object.freeze({
  itemId: FIXTURE_ITEM_ASSISTANT_ID,
  ordinal: 2,
  status: TurnItemStatus.RUNNING,
  kind: TurnItemKind.ASSISTANT as const,
  data: Object.freeze({
    runId: 'run-fixture-1',
    step: 1,
    text: '',
    final: false,
    truncated: false,
    inputTokens: null,
    outputTokens: null,
  }),
});

const ASSISTANT_COMPLETED_ITEM = Object.freeze({
  itemId: FIXTURE_ITEM_ASSISTANT_ID,
  ordinal: 2,
  status: TurnItemStatus.SUCCEEDED,
  kind: TurnItemKind.ASSISTANT as const,
  data: Object.freeze({
    runId: 'run-fixture-1',
    step: 1,
    text: '这是一个 monorepo 项目。',
    final: true,
    truncated: false,
    inputTokens: 128,
    outputTokens: 18,
  }),
});

export interface ConversationReplayFixtureBundle {
  readonly initialSnapshot: ConversationSnapshot;
  readonly frames: readonly ConversationFrame[];
  readonly expectedFinalSnapshot: ConversationSnapshot;
}

const FRAME_1_EVENTS: ConversationEvent[] = [
  {
    version: CONVERSATION_CONTRACT_VERSION,
    conversationId: FIXTURE_CONVERSATION_ID,
    seq: 1,
    turnId: FIXTURE_TURN_ID,
    at: 1700000000100,
    kind: ConversationEventKind.TURN_STARTED,
    payload: {
      turn: FIXTURE_TURN,
      conversation: RUNNING_CONVERSATION,
    },
  },
  {
    version: CONVERSATION_CONTRACT_VERSION,
    conversationId: FIXTURE_CONVERSATION_ID,
    seq: 2,
    turnId: FIXTURE_TURN_ID,
    itemId: FIXTURE_ITEM_USER_ID,
    at: 1700000000101,
    kind: ConversationEventKind.ITEM_COMPLETED,
    payload: USER_ITEM,
  },
  {
    version: CONVERSATION_CONTRACT_VERSION,
    conversationId: FIXTURE_CONVERSATION_ID,
    seq: 3,
    turnId: FIXTURE_TURN_ID,
    itemId: FIXTURE_ITEM_ASSISTANT_ID,
    at: 1700000000200,
    kind: ConversationEventKind.ITEM_STARTED,
    payload: ASSISTANT_STARTED_ITEM,
  },
];

const FRAME_2_EVENTS: ConversationEvent[] = [
  {
    version: CONVERSATION_CONTRACT_VERSION,
    conversationId: FIXTURE_CONVERSATION_ID,
    seq: 4,
    turnId: FIXTURE_TURN_ID,
    itemId: FIXTURE_ITEM_ASSISTANT_ID,
    at: 1700000000300,
    kind: ConversationEventKind.ITEM_DELTA,
    payload: { text: '这是一个 ' },
  },
  {
    version: CONVERSATION_CONTRACT_VERSION,
    conversationId: FIXTURE_CONVERSATION_ID,
    seq: 5,
    turnId: FIXTURE_TURN_ID,
    itemId: FIXTURE_ITEM_ASSISTANT_ID,
    at: 1700000000350,
    kind: ConversationEventKind.ITEM_DELTA,
    payload: { text: 'monorepo 项目。' },
  },
  {
    version: CONVERSATION_CONTRACT_VERSION,
    conversationId: FIXTURE_CONVERSATION_ID,
    seq: 6,
    turnId: FIXTURE_TURN_ID,
    itemId: FIXTURE_ITEM_ASSISTANT_ID,
    at: 1700000000450,
    kind: ConversationEventKind.ITEM_COMPLETED,
    payload: ASSISTANT_COMPLETED_ITEM,
  },
  {
    version: CONVERSATION_CONTRACT_VERSION,
    conversationId: FIXTURE_CONVERSATION_ID,
    seq: 7,
    turnId: FIXTURE_TURN_ID,
    at: 1700000000500,
    kind: ConversationEventKind.TURN_FINISHED,
    payload: {
      turn: COMPLETED_TURN,
      conversation: COMPLETED_CONVERSATION,
    },
  },
];

export const CONVERSATION_REPLAY_FIXTURES: ConversationReplayFixtureBundle =
  Object.freeze({
    initialSnapshot: Object.freeze({
      version: CONVERSATION_CONTRACT_VERSION,
      hostId: FIXTURE_HOST_ID,
      streamId: FIXTURE_STREAM_ID,
      seq: 0,
      conversation: FIXTURE_CONVERSATION,
      turns: [],
      nextBefore: null,
    }),
    frames: Object.freeze<ConversationFrame[]>([
      Object.freeze({
        hostId: FIXTURE_HOST_ID,
        version: CONVERSATION_CONTRACT_VERSION,
        kind: FrameKind.EVENTS as const,
        conversationId: FIXTURE_CONVERSATION_ID,
        streamId: FIXTURE_STREAM_ID,
        events: FRAME_1_EVENTS,
      }),
      Object.freeze({
        hostId: FIXTURE_HOST_ID,
        version: CONVERSATION_CONTRACT_VERSION,
        kind: FrameKind.EVENTS as const,
        conversationId: FIXTURE_CONVERSATION_ID,
        streamId: FIXTURE_STREAM_ID,
        events: FRAME_2_EVENTS,
      }),
    ]),
    expectedFinalSnapshot: Object.freeze({
      version: CONVERSATION_CONTRACT_VERSION,
      hostId: FIXTURE_HOST_ID,
      streamId: FIXTURE_STREAM_ID,
      seq: 7,
      conversation: COMPLETED_CONVERSATION,
      turns: [
        {
          ...COMPLETED_TURN,
          items: [USER_ITEM, ASSISTANT_COMPLETED_ITEM],
        },
      ],
      nextBefore: null,
    }),
  });
