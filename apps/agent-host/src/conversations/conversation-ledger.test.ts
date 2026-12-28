import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { openHostState } from '../host-state-db.js';
import { ConversationLedger } from './conversation-ledger.js';
import { FrameKind } from './contract.js';
import { CONVERSATION_REPLAY_FIXTURES as fixture } from './replay-fixtures.js';

it('projects interleaved streams, resumes by local sequence and rolls back a failed write', () => {
  const db = openHostState(':memory:');
  try {
    const { hostId, conversation, streamId } = fixture.initialSnapshot;
    const ledger = new ConversationLedger(db, hostId);
    ledger.migrate();
    const id = conversation.conversationId;
    const other = randomUUID();
    ledger.create(conversation, streamId, 'digest');
    ledger.create(
      { ...conversation, conversationId: other },
      randomUUID(),
      'other',
    );
    const events = fixture.frames.flatMap((frame) =>
      frame.kind === FrameKind.EVENTS ? frame.events : [],
    );
    const start = events[0]!;
    if (start.kind !== 'turn_started') {
      throw new Error('Bad fixture');
    }
    const turnId = randomUUID();
    ledger.transaction((tx) => {
      ledger.append(tx, start);
      ledger.append(tx, {
        ...start,
        conversationId: other,
        turnId,
        payload: {
          turn: { ...start.payload.turn, turnId, requestId: randomUUID() },
          conversation: {
            ...start.payload.conversation,
            conversationId: other,
            active: { turnId, status: start.payload.turn.status },
          },
        },
      });
    });
    expect(() =>
      ledger.transaction((tx) => {
        ledger.append(tx, events[1]!);
        throw new Error('abort');
      }),
    ).toThrow('abort');
    expect(ledger.snapshot(id).turns[0]?.items).toEqual([]);
    expect(ledger.readAfter(id, 1, 100)).toEqual([]);
    for (const event of events.slice(1)) {
      ledger.transaction((tx) => ledger.append(tx, event));
    }
    expect(ledger.readAfter(id, 0, 100)).toEqual(events);
    expect(ledger.readAfter(id, 3, 2)).toEqual(events.slice(3, 5));
    expect(ledger.snapshot(id)).toEqual(fixture.expectedFinalSnapshot);
    expect(ledger.snapshot(other).seq).toBe(1);
  } finally {
    db.close();
  }
});

it('migrates existing task timelines once, including tasks with no input, and retries after rollback', () => {
  const db = openHostState(':memory:');
  try {
    db.exec(`INSERT INTO tasks(id,root,parent,revision,snapshot) VALUES
  ('old','/repo','base',0,'{"candidateId":"c1"}'),('empty','/repo','base',0,'{"candidateId":"c2"}');
  INSERT INTO task_inputs(taskId,revision,candidateId,text) VALUES ('old',0,'c1','hello');
  INSERT INTO task_turns(taskId,data) VALUES ('old','{"text":"hello","reply":"answer","candidateId":"c1","revision":0,"inputTokens":[],"createdAt":0}'),('old','bad');`);
    const ledger = new ConversationLedger(db, randomUUID());
    expect(() => ledger.migrate()).toThrow();
    expect(
      db
        .prepare("SELECT name FROM sqlite_schema WHERE name='conversations'")
        .get(),
    ).toBeUndefined();
    db.exec("DELETE FROM task_turns WHERE data='bad'");
    ledger.migrate();
    ledger.migrate();
    const rows = db
      .prepare('SELECT conversationId FROM conversation_tasks ORDER BY taskId')
      .all();
    expect(rows).toHaveLength(2);
    expect(ledger.snapshot(String(rows[0]?.conversationId)).turns).toEqual([]);
    const snapshot = ledger.snapshot(String(rows[1]?.conversationId));
    expect(snapshot.turns).toHaveLength(1);
    expect(snapshot.turns[0]?.items.map((item) => item.data)).toMatchObject([
      { text: 'hello' },
      { text: 'answer' },
    ]);
    expect(snapshot.seq).toBe(0);
  } finally {
    db.close();
  }
});
