import { expect, it } from 'vitest';
import { openHostState } from '../host-state-db.js';
import { ConversationLedger } from './conversation-ledger.js';
import { ConversationStream } from './conversation-stream.js';
import {
  FrameKind,
  TurnStatus,
  TurnItemStatus,
  type ConversationFrame,
} from './contract.js';
import { CONVERSATION_REPLAY_FIXTURES as fixture } from './replay-fixtures.js';

it('replays the gap between snapshot and subscribe, then pushes only committed events', () => {
  const db = openHostState(':memory:');
  try {
    const { hostId, conversation, streamId } = fixture.initialSnapshot;
    const ledger = new ConversationLedger(db, hostId);
    ledger.migrate();
    ledger.create(conversation, streamId, 'fixture');
    const stream = new ConversationStream(ledger);
    const id = conversation.conversationId;
    const events = fixture.frames.flatMap((frame) =>
      frame.kind === FrameKind.EVENTS ? frame.events : [],
    );
    ledger.transaction((tx) => ledger.append(tx, events[0]!));
    const frames: ConversationFrame[] = [];
    const stop = stream.subscribe(id, { streamId, afterSeq: 0 }, (frame) =>
      frames.push(frame),
    );
    expect(frames[0]).toMatchObject({
      kind: FrameKind.EVENTS,
      events: events.slice(0, 1),
    });
    expect(() =>
      ledger.transaction((tx) => {
        ledger.append(tx, events[1]!);
        throw new Error('rollback');
      }),
    ).toThrow('rollback');
    expect(frames).toHaveLength(1);
    ledger.transaction((tx) => ledger.append(tx, events[1]!));
    expect(frames[1]).toMatchObject({ events: events.slice(1, 2) });
    stop();
    ledger.transaction((tx) => ledger.append(tx, events[2]!));
    expect(frames).toHaveLength(2);
    stream.subscribe(id, { streamId, afterSeq: 10 }, (frame) =>
      frames.push(frame),
    );
    expect(frames.at(-1)?.kind).toBe(FrameKind.RESYNC);
    ledger.recoverInterrupted();
    expect(ledger.snapshot(id).turns[0]?.status).toBe(TurnStatus.INTERRUPTED);
    expect(ledger.snapshot(id).turns[0]?.items[1]?.status).toBe(
      TurnItemStatus.INTERRUPTED,
    );
    expect(ledger.snapshot(id).conversation.active).toBeNull();
  } finally {
    db.close();
  }
});
