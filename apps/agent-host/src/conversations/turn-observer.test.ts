import { it, expect } from 'vitest';
import { EAgentEventType } from '@ts-code-agent/core';
import { openHostState } from '../host-state-db.js';
import { ConversationLedger } from './conversation-ledger.js';
import { TurnObserver } from './turn-observer.js';
import { FrameKind, TurnItemStatus } from './contract.js';
import { CONVERSATION_REPLAY_FIXTURES as fixture } from './replay-fixtures.js';

it('ties tool metadata to the correct run and flushes the final text once', () => {
  const db = openHostState(':memory:');
  try {
    const { conversation, streamId, hostId } = fixture.initialSnapshot;
    const ledger = new ConversationLedger(db, hostId);
    ledger.migrate();
    ledger.create(conversation, streamId, 'test');
    const frame = fixture.frames[0]!;
    if (frame.kind !== FrameKind.EVENTS) {
      throw new Error('Bad fixture');
    }
    const id = conversation.conversationId;
    const start = frame.events[0]!;
    ledger.transaction((tx) => ledger.append(tx, start));
    const observer = new TurnObserver(ledger, id, start.turnId);
    for (const runId of ['a', 'b']) {
      const fields = {
        runId,
        toolCallId: '1:1',
        toolName: 'read_baseline_file',
        step: 1,
      };
      observer.onEvent({
        ...fields,
        type: EAgentEventType.TOOL_CALL_STARTED,
        elapsedMs: 2,
      });
      observer.onToolTarget({
        runId,
        toolCallId: '1:1',
        paths: [runId + '.ts'],
        count: null,
      });
      observer.onEvent({
        ...fields,
        type: EAgentEventType.TOOL_CALL_FINISHED,
        elapsedMs: 9,
        success: true,
      });
    }
    observer.onEvent({
      type: EAgentEventType.TEXT_DELTA,
      runId: 'a',
      step: 2,
      text: '回答完成',
      elapsedMs: 10,
    });
    observer.onEvent({
      type: EAgentEventType.MODEL_FINISHED,
      runId: 'a',
      step: 2,
      usage: {},
      elapsedMs: 11,
    });
    observer.onEvent({
      type: EAgentEventType.TEXT_DELTA,
      runId: 'b',
      step: 2,
      text: '回答',
      elapsedMs: 10,
    });
    observer.onEvent({
      type: EAgentEventType.TEXT_DELTA,
      runId: 'b',
      step: 2,
      text: '完成',
      elapsedMs: 11,
    });
    observer.onEvent({
      type: EAgentEventType.MODEL_FINISHED,
      runId: 'b',
      step: 2,
      usage: { inputTokens: 42 },
      elapsedMs: 12,
    });
    expect(observer.finish(TurnItemStatus.SUCCEEDED, '回答完成').hasFinal).toBe(
      true,
    );
    expect(ledger.snapshot(id).turns[0]?.items).toMatchObject([
      { data: { paths: ['a.ts'], elapsedMs: 7 } },
      { data: { paths: ['b.ts'], elapsedMs: 7 } },
      { data: { text: '', final: false } },
      { data: { text: '回答完成', final: true, inputTokens: 42 } },
    ]);
  } finally {
    db.close();
  }
});
