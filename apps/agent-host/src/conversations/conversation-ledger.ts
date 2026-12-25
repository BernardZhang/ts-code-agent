import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { ExecutionMode } from '../shared-contract.js';
import { ledgerSchema } from './ledger-schema.js';
import {
  CONVERSATION_CONTRACT_VERSION,
  CONVERSATION_EVENT_BATCH_LIMIT,
  CONVERSATION_SNAPSHOT_TURN_LIMIT,
  ConversationEventKind,
  TurnIntent,
  TurnItemKind,
  TurnItemStatus,
  TurnStatus,
  conversationEventSchema,
  conversationSchema,
  conversationSnapshotSchema,
  turnItemSchema,
  turnSchema,
  type Conversation,
  type ConversationEvent,
  type Turn,
  type TurnItem,
} from './contract.js';

function stableId(...parts: (string | number)[]) {
  const hash = createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    '5' + hash.slice(13, 16),
    '8' + hash.slice(17, 20),
    hash.slice(20, 32),
  ].join('-');
}

const legacySchema = z.object({
  text: z.string(),
  reply: z.string().default(''),
  candidateId: z.string().nullable(),
  revision: z.number().int().nonnegative().nullable(),
  inputTokens: z.array(z.number().int().nullable()),
  createdAt: z.number().int().nonnegative(),
});

export class ConversationLedger {
  constructor(
    private readonly db: DatabaseSync,
    readonly hostId: string,
  ) {}

  private readonly watchers = new Set<(id: string) => void>();
  private readonly changed = new Set<string>();

  watch(listener: (id: string) => void) {
    this.watchers.add(listener);
    return () => {
      this.watchers.delete(listener);
    };
  }

  cursor(id: string) {
    return z
      .object({
        streamId: z.uuid(),
        seq: z.number().int(),
        prunedThrough: z.number().int(),
      })
      .parse(
        this.db
          .prepare(
            'SELECT streamId,seq,prunedThrough FROM conversations WHERE conversationId=?',
          )
          .get(id),
      );
  }

  transaction<T>(work: (tx: DatabaseSync) => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work(this.db);
      this.db.exec('COMMIT');
      const changes = [...this.changed];
      this.changed.clear();
      for (const id of changes) {
        for (const listener of this.watchers) {
          try {
            listener(id);
          } catch {
            this.watchers.delete(listener);
          }
        }
      }
      return result;
    } catch (error) {
      this.changed.clear();
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  migrate() {
    this.transaction((tx) => {
      tx.exec(
        'CREATE TABLE IF NOT EXISTS conversation_schema(version INTEGER PRIMARY KEY) STRICT',
      );
      const version = tx
        .prepare('SELECT version FROM conversation_schema')
        .get();
      if (version) {
        if (version.version !== CONVERSATION_CONTRACT_VERSION) {
          throw new Error('Unsupported conversation schema');
        }
        return;
      }
      tx.exec(ledgerSchema);
      const tasks = tx
        .prepare(
          `SELECT t.id, t.directory, p.projectId, m.executionMode, m.workspaceIdentity,
       m.projectConfigRevision FROM tasks t LEFT JOIN task_projects p ON p.taskId=t.id
       LEFT JOIN task_execution_modes m ON m.taskId=t.id ORDER BY t.id`,
        )
        .all();
      for (const task of tasks) {
        const taskId = String(task.id);
        const conversationId = stableId('task', taskId);
        const history = tx
          .prepare(
            'SELECT seq,data FROM task_turns WHERE taskId=? ORDER BY seq',
          )
          .all(taskId);
        const directory = task.directory
          ? z
              .object({ identity: z.string() })
              .parse(JSON.parse(String(task.directory)))
          : null;
        const identity =
          z.string().nullish().parse(task.workspaceIdentity) ||
          directory?.identity;
        const first = history[0];
        const title = first
          ? legacySchema.parse(JSON.parse(String(first.data))).text
          : taskId;
        this.create(
          {
            conversationId,
            projectId: task.projectId ? String(task.projectId) : null,
            workspaceIdentity: identity || 'legacy:' + taskId,
            executionMode: ExecutionModeSchema.parse(
              task.executionMode ?? ExecutionMode.ISOLATED_REVIEW,
            ),
            configRevision: Number(task.projectConfigRevision ?? 0),
            title: Array.from(title).slice(0, 100).join('') || taskId,
            updatedAt: 0,
            current: null,
            active: null,
            writable: false,
          },
          stableId('stream', taskId),
          'legacy',
        );
        tx.prepare('INSERT INTO conversation_tasks VALUES(?,?,1)').run(
          taskId,
          conversationId,
        );
        for (const [index, row] of history.entries()) {
          const data = legacySchema.parse(JSON.parse(String(row.data)));
          const turnId = stableId('turn', taskId, Number(row.seq));
          const binding =
            data.candidateId && data.revision !== null
              ? {
                  taskId,
                  revision: data.revision,
                  candidateId: data.candidateId,
                }
              : null;
          this.saveTurn(conversationId, {
            turnId,
            ordinal: index + 1,
            requestId: stableId('request', turnId),
            intent: TurnIntent.LEGACY,
            status: TurnStatus.COMPLETED,
            binding,
            model: null,
            startedAt: data.createdAt || null,
            finishedAt: null,
            sourceItemId: null,
          });
          for (const [position, text] of [data.text, data.reply].entries()) {
            if (position && !text) {
              continue;
            }
            this.saveItem(turnId, {
              itemId: stableId('item', turnId, position),
              ordinal: position + 1,
              kind: TurnItemKind.LEGACY,
              status: TurnItemStatus.SUCCEEDED,
              data: {
                text,
                binding,
                inputTokens: position ? [] : data.inputTokens,
              },
            });
          }
        }
      }
      tx.prepare('INSERT INTO conversation_schema VALUES (?)').run(
        CONVERSATION_CONTRACT_VERSION,
      );
    });
  }

  recoverInterrupted() {
    const ids = this.db
      .prepare('SELECT conversationId FROM turns WHERE status=?')
      .all(TurnStatus.RUNNING);
    for (const row of ids) {
      const snapshot = this.snapshot(String(row.conversationId));
      const turn = snapshot.turns.find(
        (item) => item.status === TurnStatus.RUNNING,
      );
      if (!turn) {
        throw new Error('Missing active turn');
      }
      const at = Date.now();
      let seq = snapshot.seq;
      const base = {
        conversationId: snapshot.conversation.conversationId,
        turnId: turn.turnId,
        at,
        version: CONVERSATION_CONTRACT_VERSION,
      };
      this.transaction((tx) => {
        for (const item of turn.items) {
          if (item.status === TurnItemStatus.RUNNING) {
            this.append(tx, {
              ...base,
              seq: ++seq,
              kind: ConversationEventKind.ITEM_COMPLETED,
              itemId: item.itemId,
              payload: { ...item, status: TurnItemStatus.INTERRUPTED },
            });
          }
        }
        const fields = turnSchema.strip().parse(turn);
        this.append(tx, {
          ...base,
          seq: ++seq,
          kind: ConversationEventKind.TURN_FINISHED,
          payload: {
            turn: { ...fields, status: TurnStatus.INTERRUPTED, finishedAt: at },
            conversation: {
              ...snapshot.conversation,
              active: null,
              updatedAt: at,
            },
          },
        });
      });
    }
  }

  create(input: Conversation, streamId: string, digest: string) {
    const c = conversationSchema.parse(input);
    if (this.db.isTransaction) {
      this.changed.add(c.conversationId);
    }
    this.db
      .prepare(
        `INSERT INTO conversations(conversationId,projectId,workspaceIdentity,executionMode,configRevision,
     title,updatedAt,streamId,createDigest) VALUES(?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        c.conversationId,
        c.projectId,
        c.workspaceIdentity,
        c.executionMode,
        c.configRevision,
        c.title,
        c.updatedAt,
        streamId,
        digest,
      );
  }

  private saveTurn(id: string, turn: Turn) {
    const b = turn.binding;
    const result = this.db
      .prepare(
        `INSERT INTO turns VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(turnId) DO UPDATE SET status=excluded.status,taskId=excluded.taskId,revision=excluded.revision,
     candidateId=excluded.candidateId,finishedAt=excluded.finishedAt WHERE conversationId=excluded.conversationId AND ordinal=excluded.ordinal AND requestId=excluded.requestId`,
      )
      .run(
        turn.turnId,
        id,
        turn.ordinal,
        turn.requestId,
        turn.intent,
        turn.status,
        b?.taskId ?? null,
        b?.revision ?? null,
        b?.candidateId ?? null,
        turn.model,
        turn.startedAt,
        turn.finishedAt,
        turn.sourceItemId,
      );
    if (!result.changes) {
      throw new Error('Turn identity mismatch');
    }
  }

  private saveItem(turnId: string, item: TurnItem) {
    const parsed = turnItemSchema.parse(item);
    const result = this.db
      .prepare(
        `INSERT INTO turn_items VALUES(?,?,?,?,?,?) ON CONFLICT(itemId) DO UPDATE SET
      status=excluded.status,dataJson=excluded.dataJson WHERE turnId=excluded.turnId AND kind=excluded.kind AND ordinal=excluded.ordinal`,
      )
      .run(
        parsed.itemId,
        turnId,
        parsed.ordinal,
        parsed.kind,
        parsed.status,
        JSON.stringify(parsed.data),
      );
    if (!result.changes) {
      throw new Error('Item identity mismatch');
    }
  }

  append(tx: DatabaseSync, input: ConversationEvent) {
    if (tx !== this.db || !tx.isTransaction) {
      throw new Error('Transaction required');
    }
    const event = conversationEventSchema.parse(input);
    this.changed.add(event.conversationId);
    const { conversationId, turnId, seq, kind, payload, at } = event;
    const changed = tx
      .prepare(
        'UPDATE conversations SET seq=?,updatedAt=? WHERE conversationId=? AND seq=?',
      )
      .run(seq, at, conversationId, seq - 1);
    if (!changed.changes) {
      throw new Error('Invalid conversation sequence');
    }
    if (!('itemId' in event)) {
      const { turn, conversation } = event.payload;
      if (
        turn.turnId !== turnId ||
        conversation.conversationId !== conversationId
      ) {
        throw new Error('Mismatched event');
      }
      this.saveTurn(conversationId, turn);
      tx.prepare(
        'UPDATE conversations SET title=?,updatedAt=? WHERE conversationId=?',
      ).run(conversation.title, conversation.updatedAt, conversationId);
    } else if (event.kind === ConversationEventKind.ITEM_DELTA) {
      const row = tx
        .prepare('SELECT * FROM turn_items WHERE turnId=? AND itemId=?')
        .get(turnId, event.itemId);
      const item = this.item(row);
      if (
        item.kind !== TurnItemKind.ASSISTANT ||
        item.status !== TurnItemStatus.RUNNING
      ) {
        throw new Error('Invalid delta target');
      }
      item.data.text += event.payload.text;
      this.saveItem(turnId, item);
    } else {
      this.saveItem(turnId, event.payload);
    }
    tx.prepare('INSERT INTO conversation_events VALUES(?,?,?,?,?,?,?,?)').run(
      conversationId,
      seq,
      event.version,
      turnId,
      'itemId' in event ? event.itemId : null,
      at,
      kind,
      JSON.stringify(payload),
    );
  }

  private item(row: Record<string, unknown> | undefined) {
    if (!row) {
      throw new Error('Missing item');
    }
    const { dataJson, itemId, ordinal, kind, status } = row;
    return turnItemSchema.parse({
      itemId,
      ordinal,
      kind,
      status,
      data: JSON.parse(String(dataJson)),
    });
  }

  readAfter(id: string, seq: number, limit: number) {
    if (
      !Number.isSafeInteger(seq) ||
      seq < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1
    ) {
      throw new RangeError('Invalid cursor');
    }
    return this.db
      .prepare(
        'SELECT * FROM conversation_events WHERE conversationId=? AND seq>? ORDER BY seq LIMIT ?',
      )
      .all(id, seq, Math.min(limit, CONVERSATION_EVENT_BATCH_LIMIT))
      .map(({ payloadJson, itemId, ...fields }) =>
        conversationEventSchema.parse({
          ...fields,
          ...(itemId ? { itemId } : {}),
          payload: JSON.parse(String(payloadJson)),
        }),
      );
  }

  bind(conversationId: string, taskId: string) {
    if (!this.db.isTransaction) {
      throw new Error('Transaction required');
    }
    this.db
      .prepare(
        'UPDATE conversation_tasks SET isCurrent=0 WHERE conversationId=?',
      )
      .run(conversationId);
    const result = this.db
      .prepare(
        'INSERT INTO conversation_tasks VALUES(?,?,1) ON CONFLICT(taskId) DO UPDATE SET isCurrent=1 WHERE conversationId=excluded.conversationId',
      )
      .run(taskId, conversationId);
    if (!result.changes) {
      throw new Error('Task belongs to another conversation');
    }
  }

  list(cursor?: string) {
    const rows = this.db
      .prepare(
        'SELECT conversationId FROM conversations WHERE conversationId>? ORDER BY conversationId LIMIT 51',
      )
      .all(cursor ?? '');
    return {
      conversations: rows
        .slice(0, 50)
        .map((row) => this.snapshot(String(row.conversationId)).conversation),
      nextCursor: rows.length > 50 ? String(rows[49]?.conversationId) : null,
    };
  }

  refreshBinding(taskId: string) {
    const row = this.db
      .prepare(
        'SELECT conversationId FROM conversation_tasks WHERE taskId=? AND isCurrent=1',
      )
      .get(taskId);
    if (!row) {
      return;
    }
    const snapshot = this.snapshot(String(row.conversationId));
    const turn = snapshot.turns.at(-1);
    if (!turn || !snapshot.conversation.current) {
      return;
    }
    const at = Date.now();
    const conversation = { ...snapshot.conversation, updatedAt: at };
    this.transaction((tx) =>
      this.append(tx, {
        conversationId: conversation.conversationId,
        turnId: turn.turnId,
        seq: snapshot.seq + 1,
        at,
        version: CONVERSATION_CONTRACT_VERSION,
        kind: ConversationEventKind.TURN_UPDATED,
        payload: { conversation, turn: turnSchema.strip().parse(turn) },
      }),
    );
  }

  turn(id: string, turnId: string) {
    const row = this.db
      .prepare('SELECT ordinal FROM turns WHERE conversationId=? AND turnId=?')
      .get(id, turnId);
    if (!row) {
      return undefined;
    }
    return this.snapshot(id, Number(row.ordinal) + 1).turns.at(-1);
  }

  find(id: string, before?: number) {
    return this.creationDigest(id) ? this.snapshot(id, before) : undefined;
  }

  creationDigest(id: string) {
    return this.db
      .prepare('SELECT createDigest FROM conversations WHERE conversationId=?')
      .get(id)?.createDigest;
  }

  receipt(id: string) {
    return this.db
      .prepare(
        'SELECT digest,receiptJson FROM conversation_requests WHERE requestId=?',
      )
      .get(id);
  }

  snapshot(id: string, beforeTurn = Number.MAX_SAFE_INTEGER) {
    return this.transaction((tx) => {
      const row = tx
        .prepare(
          'SELECT conversationId,projectId,workspaceIdentity,executionMode,configRevision,title,updatedAt,seq,streamId FROM conversations WHERE conversationId=?',
        )
        .get(id);
      if (!row) {
        throw new Error('Unknown conversation');
      }
      const { seq, streamId, ...fields } = row;
      const active =
        tx
          .prepare(
            'SELECT turnId,status FROM turns WHERE conversationId=? AND status IN (?,?)',
          )
          .get(id, TurnStatus.RUNNING, TurnStatus.WAITING_AUTHORIZATION) ??
        null;
      const current =
        tx
          .prepare(
            `SELECT t.id AS taskId,t.revision,json_extract(t.snapshot,'$.candidateId') AS candidateId
       FROM tasks t JOIN conversation_tasks c ON c.taskId=t.id WHERE c.conversationId=? AND c.isCurrent=1`,
          )
          .get(id) ?? null;
      const rows = tx
        .prepare(
          'SELECT turnId,ordinal,requestId,intent,status,taskId,revision,candidateId,model,startedAt,finishedAt,sourceItemId FROM turns WHERE conversationId=? AND ordinal<? ORDER BY ordinal DESC LIMIT ?',
        )
        .all(id, beforeTurn, CONVERSATION_SNAPSHOT_TURN_LIMIT + 1);
      const more = rows.length > CONVERSATION_SNAPSHOT_TURN_LIMIT;
      const turns = rows
        .slice(0, CONVERSATION_SNAPSHOT_TURN_LIMIT)
        .reverse()
        .map(({ taskId, revision, candidateId, ...turn }) => ({
          ...turn,
          binding: taskId ? { taskId, revision, candidateId } : null,
          items: tx
            .prepare('SELECT * FROM turn_items WHERE turnId=? ORDER BY ordinal')
            .all(turn.turnId ?? null)
            .map((row) => this.item(row)),
        }));
      return conversationSnapshotSchema.parse({
        version: CONVERSATION_CONTRACT_VERSION,
        hostId: this.hostId,
        streamId,
        seq,
        conversation: {
          ...fields,
          current,
          active,
          writable: !String(fields.workspaceIdentity).startsWith('legacy:'),
        },
        turns,
        nextBefore: more
          ? rows[CONVERSATION_SNAPSHOT_TURN_LIMIT - 1]?.ordinal
          : null,
      });
    });
  }
}
const ExecutionModeSchema = z.enum(ExecutionMode);
