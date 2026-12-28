import { describe, expect, it } from 'vitest';
import {
  ActionKind,
  CONVERSATION_ASSISTANT_SEGMENT_BYTE_LIMIT,
  CONVERSATION_EVENT_BATCH_LIMIT,
  CONVERSATION_MAX_REFERENCES,
  CONVERSATION_TEXT_BYTE_LIMIT,
  ConversationErrorCode,
  ConversationEventKind,
  FrameKind,
  TurnIntent,
  TurnItemKind,
  TurnItemStatus,
  TurnStatus,
  actionInputSchema,
  cancelTurnInputSchema,
  conversationEventSchema,
  conversationFailureSchema,
  conversationFrameSchema,
  conversationListResponseSchema,
  conversationSchema,
  conversationSnapshotSchema,
  createConversationInputSchema,
  referencePageSchema,
  referenceQuerySchema,
  startTurnInputSchema,
  turnItemSchema,
  turnReceiptSchema,
  turnSchema,
} from './contract.js';
import {
  ChangeKind,
  ExecutionMode,
  GrantScope,
  IntentStatus,
  ValidationChannel,
} from '../ui-contract.js';
import {
  CONVERSATION_REPLAY_FIXTURES,
  FIXTURE_BINDING,
  FIXTURE_CONVERSATION,
  FIXTURE_CONVERSATION_ID,
  FIXTURE_HOST_ID,
  FIXTURE_ITEM_ASSISTANT_ID,
  FIXTURE_ITEM_USER_ID,
  FIXTURE_PROJECT_ID,
  FIXTURE_REQUEST_ID,
  FIXTURE_STREAM_ID,
  FIXTURE_TURN,
  FIXTURE_TURN_ID,
} from './replay-fixtures.js';

const TREE_A = 'a'.repeat(40);
const TREE_B = 'b'.repeat(40);
const DIGEST = 'c'.repeat(64);
const UUID_ALT = '11111111-1111-4111-8111-111111111111';

describe('conversation contract v1', () => {
  it('validates Conversation, Turn, Receipt, Snapshot, ListResponse, and Failure', () => {
    expect(conversationSchema.parse(FIXTURE_CONVERSATION)).toEqual(
      FIXTURE_CONVERSATION,
    );
    expect(turnSchema.parse(FIXTURE_TURN)).toEqual(FIXTURE_TURN);

    const receipt = {
      conversationId: FIXTURE_CONVERSATION_ID,
      turnId: FIXTURE_TURN_ID,
      requestId: FIXTURE_REQUEST_ID,
      status: TurnStatus.RUNNING,
      seq: 1,
    };
    expect(turnReceiptSchema.parse(receipt)).toEqual(receipt);

    const snapshot = {
      version: 1 as const,
      hostId: FIXTURE_HOST_ID,
      streamId: FIXTURE_STREAM_ID,
      seq: 2,
      conversation: FIXTURE_CONVERSATION,
      turns: [
        {
          ...FIXTURE_TURN,
          items: [
            {
              itemId: FIXTURE_ITEM_USER_ID,
              ordinal: 1,
              status: TurnItemStatus.SUCCEEDED,
              kind: TurnItemKind.USER,
              data: { text: '你好', references: ['README.md'] },
            },
          ],
        },
      ],
      nextBefore: null,
    };
    expect(conversationSnapshotSchema.parse(snapshot)).toEqual(snapshot);

    const list = {
      conversations: [FIXTURE_CONVERSATION],
      nextCursor: null,
    };
    expect(conversationListResponseSchema.parse(list)).toEqual(list);

    const failure = {
      code: ConversationErrorCode.BUSY,
      detail: 'Another turn is already running.',
      activeTurnId: FIXTURE_TURN_ID,
      current: FIXTURE_BINDING,
    };
    expect(conversationFailureSchema.parse(failure)).toEqual(failure);
  });

  it('validates all TurnItemKind discriminated union variants', () => {
    const items = [
      {
        itemId: FIXTURE_ITEM_USER_ID,
        ordinal: 1,
        status: TurnItemStatus.SUCCEEDED,
        kind: TurnItemKind.USER,
        data: { text: 'Explain index.ts', references: ['src/index.ts'] },
      },
      {
        itemId: FIXTURE_ITEM_ASSISTANT_ID,
        ordinal: 2,
        status: TurnItemStatus.SUCCEEDED,
        kind: TurnItemKind.ASSISTANT,
        data: {
          runId: 'run-1',
          step: 1,
          text: 'Here is the explanation.',
          final: true,
          truncated: false,
          inputTokens: 120,
          outputTokens: 45,
        },
      },
      {
        itemId: UUID_ALT,
        ordinal: 3,
        status: TurnItemStatus.SUCCEEDED,
        kind: TurnItemKind.TOOL,
        data: {
          runId: 'run-1',
          toolCallId: 'call-1',
          name: 'read_baseline_file',
          paths: ['src/index.ts'],
          count: 1,
          elapsedMs: 12,
          errorCode: null,
        },
      },
      {
        itemId: UUID_ALT,
        ordinal: 4,
        status: TurnItemStatus.SUCCEEDED,
        kind: TurnItemKind.CHANGE,
        data: {
          ...FIXTURE_BINDING,
          beforeTree: TREE_A,
          afterTree: TREE_B,
          files: [
            {
              path: 'src/index.ts',
              kind: ChangeKind.MODIFY,
              added: 4,
              removed: 1,
            },
          ],
        },
      },
      {
        itemId: UUID_ALT,
        ordinal: 5,
        status: TurnItemStatus.SUCCEEDED,
        kind: TurnItemKind.WRITE,
        data: {
          ...FIXTURE_BINDING,
          checkpointId: 'cp-1',
          writtenPaths: ['src/index.ts'],
          conflictPath: null,
        },
      },
      {
        itemId: UUID_ALT,
        ordinal: 6,
        status: TurnItemStatus.FAILED,
        kind: TurnItemKind.VALIDATION,
        data: {
          ...FIXTURE_BINDING,
          attemptId: 'att-1',
          checkpointId: 'cp-1',
          channel: ValidationChannel.LOCAL_SANDBOX,
          argv: ['pnpm', 'test'],
          exitCode: -1,
          elapsedMs: 250,
          summary: '1 test failed',
          truncated: false,
        },
      },
      {
        itemId: UUID_ALT,
        ordinal: 7,
        status: TurnItemStatus.WAITING,
        kind: TurnItemKind.AUTHORIZATION,
        data: {
          ...FIXTURE_BINDING,
          challenge: {
            challengeId: 'ch-1',
            channel: ValidationChannel.LOCAL_SANDBOX,
            argv: ['pnpm', 'test'],
            cwd: '/repo',
            policyId: 'policy-1',
          },
          checkpointId: 'cp-1',
          attemptId: 'att-1',
          scope: null,
        },
      },
      {
        itemId: UUID_ALT,
        ordinal: 8,
        status: TurnItemStatus.SUCCEEDED,
        kind: TurnItemKind.DELIVERY,
        data: {
          ...FIXTURE_BINDING,
          deliveryId: 'del-1',
          status: IntentStatus.PUBLISHED,
        },
      },
      {
        itemId: UUID_ALT,
        ordinal: 9,
        status: TurnItemStatus.SUCCEEDED,
        kind: TurnItemKind.UNDO,
        data: {
          ...FIXTURE_BINDING,
          checkpointIds: ['cp-1'],
          restoredPaths: ['src/index.ts'],
          conflictPath: null,
        },
      },
      {
        itemId: UUID_ALT,
        ordinal: 10,
        status: TurnItemStatus.FAILED,
        kind: TurnItemKind.ERROR,
        data: {
          code: 'candidateModelTimeout',
          detail: 'Model timed out',
        },
      },
      {
        itemId: UUID_ALT,
        ordinal: 11,
        status: TurnItemStatus.SUCCEEDED,
        kind: TurnItemKind.LEGACY,
        data: {
          text: 'legacy goal',
          binding: FIXTURE_BINDING,
          inputTokens: [100, null],
        },
      },
    ];

    for (const item of items) {
      expect(turnItemSchema.parse(item)).toEqual(item);
    }
  });

  it('validates CreateConversation, StartTurn, Action, CancelTurn, ReferenceQuery and ReferencePage', () => {
    expect(
      createConversationInputSchema.parse({
        conversationId: FIXTURE_CONVERSATION_ID,
        projectId: FIXTURE_PROJECT_ID,
        workspaceIdentity: 'git:abc',
        executionMode: ExecutionMode.DIRECT,
        configRevision: 2,
      }),
    ).toBeTruthy();

    expect(
      createConversationInputSchema.parse({
        conversationId: FIXTURE_CONVERSATION_ID,
        projectId: null,
        workspaceIdentity: 'dir:abc',
        executionMode: ExecutionMode.ISOLATED_REVIEW,
        configRevision: 0,
      }),
    ).toBeTruthy();

    expect(
      startTurnInputSchema.parse({
        requestId: FIXTURE_REQUEST_ID,
        text: 'hello',
        references: ['README.md', 'src/index.ts'],
        model: 'qwen2.5-coder:7b',
        intent: TurnIntent.AUTO,
        expected: null,
      }),
    ).toBeTruthy();

    expect(
      startTurnInputSchema.parse({
        requestId: FIXTURE_REQUEST_ID,
        text: 'revise it',
        references: [],
        model: null,
        intent: TurnIntent.REVISE,
        expected: FIXTURE_BINDING,
      }),
    ).toBeTruthy();

    const actions = [
      {
        requestId: FIXTURE_REQUEST_ID,
        sourceItemId: FIXTURE_ITEM_USER_ID,
        expected: FIXTURE_BINDING,
        kind: ActionKind.AUTHORIZE,
        challengeId: 'ch-1',
        scope: GrantScope.ONCE,
      },
      {
        requestId: FIXTURE_REQUEST_ID,
        sourceItemId: FIXTURE_ITEM_USER_ID,
        expected: FIXTURE_BINDING,
        kind: ActionKind.DECLINE,
        challengeId: 'ch-1',
      },
      {
        requestId: FIXTURE_REQUEST_ID,
        sourceItemId: FIXTURE_ITEM_USER_ID,
        expected: FIXTURE_BINDING,
        kind: ActionKind.VERIFY,
      },
      {
        requestId: FIXTURE_REQUEST_ID,
        sourceItemId: FIXTURE_ITEM_USER_ID,
        expected: FIXTURE_BINDING,
        kind: ActionKind.UNDO,
        checkpointId: 'cp-1',
      },
      {
        requestId: FIXTURE_REQUEST_ID,
        sourceItemId: FIXTURE_ITEM_USER_ID,
        expected: FIXTURE_BINDING,
        kind: ActionKind.RESUME,
        checkpointId: 'cp-1',
      },
      {
        requestId: FIXTURE_REQUEST_ID,
        sourceItemId: FIXTURE_ITEM_USER_ID,
        expected: FIXTURE_BINDING,
        kind: ActionKind.APPROVE,
        patchDigest: DIGEST,
        attemptId: 'att-1',
        allowUnverified: false,
      },
      {
        requestId: FIXTURE_REQUEST_ID,
        sourceItemId: FIXTURE_ITEM_USER_ID,
        expected: FIXTURE_BINDING,
        kind: ActionKind.RESUME_DELIVERY,
        deliveryId: 'del-1',
      },
      {
        requestId: FIXTURE_REQUEST_ID,
        sourceItemId: FIXTURE_ITEM_USER_ID,
        expected: FIXTURE_BINDING,
        kind: ActionKind.WITHDRAW_DELIVERY,
        deliveryId: 'del-1',
      },
    ];
    for (const action of actions) {
      expect(actionInputSchema.parse(action)).toEqual(action);
    }

    expect(
      cancelTurnInputSchema.parse({ requestId: FIXTURE_REQUEST_ID }),
    ).toEqual({ requestId: FIXTURE_REQUEST_ID });

    expect(
      referenceQuerySchema.parse({
        projectId: null,
        workspaceIdentity: 'dir:abc',
        executionMode: ExecutionMode.ISOLATED_REVIEW,
        expected: null,
        prefix: 'src/',
        cursor: null,
      }),
    ).toBeTruthy();

    expect(
      referencePageSchema.parse({
        paths: ['src/a.ts', 'src/b.ts'],
        nextCursor: 'cursor-1',
      }),
    ).toBeTruthy();
  });

  it('rejects illegal combinations and enforces byte/reference/strict constraints', () => {
    // No project cannot use DIRECT mode or non-zero configRevision
    expect(
      createConversationInputSchema.safeParse({
        conversationId: FIXTURE_CONVERSATION_ID,
        projectId: null,
        workspaceIdentity: 'dir:abc',
        executionMode: ExecutionMode.DIRECT,
        configRevision: 0,
      }).success,
    ).toBe(false);

    expect(
      createConversationInputSchema.safeParse({
        conversationId: FIXTURE_CONVERSATION_ID,
        projectId: null,
        workspaceIdentity: 'dir:abc',
        executionMode: ExecutionMode.ISOLATED_REVIEW,
        configRevision: 1,
      }).success,
    ).toBe(false);

    // REVISE requires non-null expected
    expect(
      startTurnInputSchema.safeParse({
        requestId: FIXTURE_REQUEST_ID,
        text: 'revise',
        references: [],
        model: null,
        intent: TurnIntent.REVISE,
        expected: null,
      }).success,
    ).toBe(false);

    // Empty or whitespace-only text rejected
    expect(
      startTurnInputSchema.safeParse({
        requestId: FIXTURE_REQUEST_ID,
        text: '   \n\t ',
        references: [],
        model: null,
        intent: TurnIntent.AUTO,
        expected: null,
      }).success,
    ).toBe(false);

    // UTF-8 byte limit on text: 32 KiB exact passes, 32 KiB + 1 fails
    const exactBytes = 'a'.repeat(CONVERSATION_TEXT_BYTE_LIMIT);
    expect(
      startTurnInputSchema.safeParse({
        requestId: FIXTURE_REQUEST_ID,
        text: exactBytes,
        references: [],
        model: null,
        intent: TurnIntent.AUTO,
        expected: null,
      }).success,
    ).toBe(true);
    expect(
      startTurnInputSchema.safeParse({
        requestId: FIXTURE_REQUEST_ID,
        text: exactBytes + 'a',
        references: [],
        model: null,
        intent: TurnIntent.AUTO,
        expected: null,
      }).success,
    ).toBe(false);
    // Multibyte Chinese: 10923 * 3 = 32769 bytes > 32768
    expect(
      startTurnInputSchema.safeParse({
        requestId: FIXTURE_REQUEST_ID,
        text: '中'.repeat(10923),
        references: [],
        model: null,
        intent: TurnIntent.AUTO,
        expected: null,
      }).success,
    ).toBe(false);

    // References: max 8 unique relative paths; reject duplicates, >8, absolute, ..
    expect(
      startTurnInputSchema.safeParse({
        requestId: FIXTURE_REQUEST_ID,
        text: 'hi',
        references: Array.from(
          { length: CONVERSATION_MAX_REFERENCES + 1 },
          (_, i) => `file-${i}.ts`,
        ),
        model: null,
        intent: TurnIntent.AUTO,
        expected: null,
      }).success,
    ).toBe(false);
    expect(
      startTurnInputSchema.safeParse({
        requestId: FIXTURE_REQUEST_ID,
        text: 'hi',
        references: ['a.ts', 'a.ts'],
        model: null,
        intent: TurnIntent.AUTO,
        expected: null,
      }).success,
    ).toBe(false);
    expect(
      startTurnInputSchema.safeParse({
        requestId: FIXTURE_REQUEST_ID,
        text: 'hi',
        references: ['/etc/passwd'],
        model: null,
        intent: TurnIntent.AUTO,
        expected: null,
      }).success,
    ).toBe(false);
    expect(
      startTurnInputSchema.safeParse({
        requestId: FIXTURE_REQUEST_ID,
        text: 'hi',
        references: ['../secret.txt'],
        model: null,
        intent: TurnIntent.AUTO,
        expected: null,
      }).success,
    ).toBe(false);

    // Event itemId mismatch rejected
    expect(
      conversationEventSchema.safeParse({
        version: 1,
        conversationId: FIXTURE_CONVERSATION_ID,
        seq: 1,
        turnId: FIXTURE_TURN_ID,
        at: 1700000000000,
        kind: ConversationEventKind.ITEM_STARTED,
        itemId: UUID_ALT,
        payload: {
          itemId: FIXTURE_ITEM_USER_ID,
          ordinal: 1,
          status: TurnItemStatus.SUCCEEDED,
          kind: TurnItemKind.USER,
          data: { text: 'hi', references: [] },
        },
      }).success,
    ).toBe(false);

    // TURN_STARTED with itemId rejected (strict)
    expect(
      conversationEventSchema.safeParse({
        version: 1,
        conversationId: FIXTURE_CONVERSATION_ID,
        seq: 1,
        turnId: FIXTURE_TURN_ID,
        at: 1700000000000,
        kind: ConversationEventKind.TURN_STARTED,
        itemId: FIXTURE_ITEM_USER_ID,
        payload: {
          turn: FIXTURE_TURN,
          conversation: FIXTURE_CONVERSATION,
        },
      }).success,
    ).toBe(false);

    // Assistant text > 64 KiB rejected
    expect(
      turnItemSchema.safeParse({
        itemId: FIXTURE_ITEM_ASSISTANT_ID,
        ordinal: 2,
        status: TurnItemStatus.SUCCEEDED,
        kind: TurnItemKind.ASSISTANT,
        data: {
          runId: 'run-1',
          step: 1,
          text: 'a'.repeat(CONVERSATION_ASSISTANT_SEGMENT_BYTE_LIMIT + 1),
          final: true,
          truncated: false,
          inputTokens: null,
          outputTokens: null,
        },
      }).success,
    ).toBe(false);

    // Frame with mismatched event conversationId or > 100 events rejected
    expect(
      conversationFrameSchema.safeParse({
        hostId: FIXTURE_HOST_ID,
        version: 1,
        kind: FrameKind.EVENTS,
        conversationId: FIXTURE_CONVERSATION_ID,
        streamId: FIXTURE_STREAM_ID,
        events: [
          {
            version: 1,
            conversationId: UUID_ALT,
            seq: 1,
            turnId: FIXTURE_TURN_ID,
            at: 1700000000000,
            kind: ConversationEventKind.TURN_STARTED,
            payload: {
              turn: FIXTURE_TURN,
              conversation: FIXTURE_CONVERSATION,
            },
          },
        ],
      }).success,
    ).toBe(false);

    expect(CONVERSATION_EVENT_BATCH_LIMIT).toBe(100);
  });

  it('validates all frozen replay fixtures', () => {
    expect(CONVERSATION_REPLAY_FIXTURES.initialSnapshot).toBeTruthy();
    expect(
      conversationSnapshotSchema.parse(
        CONVERSATION_REPLAY_FIXTURES.initialSnapshot,
      ),
    ).toEqual(CONVERSATION_REPLAY_FIXTURES.initialSnapshot);

    for (const frame of CONVERSATION_REPLAY_FIXTURES.frames) {
      expect(conversationFrameSchema.parse(frame)).toEqual(frame);
    }

    expect(
      conversationSnapshotSchema.parse(
        CONVERSATION_REPLAY_FIXTURES.expectedFinalSnapshot,
      ),
    ).toEqual(CONVERSATION_REPLAY_FIXTURES.expectedFinalSnapshot);
  });
});
