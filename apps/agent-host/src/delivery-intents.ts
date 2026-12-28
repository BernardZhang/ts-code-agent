import type { DatabaseSync } from 'node:sqlite';
import { openHostState } from './host-state-db.js';
import { isDeepStrictEqual } from 'node:util';
import { IntentStatus } from './ui-contract.js';

export { IntentStatus };

export interface DeliveryIntent {
  taskId: string;
  requestId: string;
  revision: number;
  candidateId: string;
  tree: string;
  policyId: string;
  attemptId: string;
  ref: string;
  expected: string | null;
  commit: string;
}

export interface StoredIntent extends DeliveryIntent {
  status: IntentStatus;
}

function decode(row: Record<string, unknown>): StoredIntent {
  const {
    taskId,
    requestId,
    revision,
    candidateId,
    tree,
    policyId,
    attemptId,
    ref,
    expected,
    commit,
    status,
  } = row;
  if (
    typeof taskId !== 'string' ||
    typeof requestId !== 'string' ||
    typeof revision !== 'number' ||
    !Number.isSafeInteger(revision) ||
    typeof candidateId !== 'string' ||
    typeof tree !== 'string' ||
    typeof policyId !== 'string' ||
    typeof attemptId !== 'string' ||
    typeof ref !== 'string' ||
    (expected !== null && typeof expected !== 'string') ||
    typeof commit !== 'string' ||
    (status !== IntentStatus.PENDING &&
      status !== IntentStatus.PUBLISHED &&
      status !== IntentStatus.CONFLICT &&
      status !== IntentStatus.WITHDRAWN)
  ) {
    throw new Error('Invalid stored delivery intent.');
  }
  return {
    taskId,
    requestId,
    revision,
    candidateId,
    tree,
    policyId,
    attemptId,
    ref,
    expected,
    commit,
    status,
  };
}

/** Host-owned SQLite state. The database must be in the Host's private data directory. */
export class DeliveryIntentStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = openHostState(path);
  }

  record(intent: DeliveryIntent): StoredIntent {
    return this.claim(intent).stored;
  }

  claim(
    intent: DeliveryIntent,
    requireRegistered = false,
  ): { stored: StoredIntent; created: boolean } {
    const insert = this.db
      .prepare(
        `
      INSERT INTO delivery_intents (
        taskId, requestId, revision, candidateId, tree, policyId, attemptId,
        ref, expected, "commit", status
      ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE (EXISTS (SELECT 1 FROM tasks WHERE id = ? AND revision = ?)
         OR (? = 0 AND NOT EXISTS (SELECT 1 FROM tasks WHERE id = ?)))
        AND NOT EXISTS (
          SELECT 1 FROM delivery_intents AS d WHERE d.taskId = ? AND
          ((d.status = ? AND (d.revision = ? OR NOT EXISTS (SELECT 1 FROM tasks WHERE id=d.taskId))) OR (d.status = ? AND EXISTS (
            SELECT 1 FROM directory_delivery_files AS f
            WHERE f.taskId = d.taskId AND f.requestId = d.requestId
          )))
        )
      ON CONFLICT(taskId, requestId) DO NOTHING
    `,
      )
      .run(
        intent.taskId,
        intent.requestId,
        intent.revision,
        intent.candidateId,
        intent.tree,
        intent.policyId,
        intent.attemptId,
        intent.ref,
        intent.expected,
        intent.commit,
        IntentStatus.PENDING,
        intent.taskId,
        intent.revision,
        Number(requireRegistered),
        intent.taskId,
        intent.taskId,
        IntentStatus.PUBLISHED,intent.revision,
        IntentStatus.CONFLICT,
      );
    const stored = this.find(intent.taskId, intent.requestId);
    if (!stored) {
      throw new Error('Delivery intent task revision is stale or missing.');
    }
    const { status, ...original } = stored;
    if (!isDeepStrictEqual(original, intent)) {
      throw new Error('Delivery request ID was reused with different intent.');
    }
    return { stored: { ...original, status }, created: insert.changes === 1 };
  }

  find(taskId: string, requestId: string): StoredIntent | undefined {
    const row = this.db
      .prepare(
        'SELECT * FROM delivery_intents WHERE taskId = ? AND requestId = ?',
      )
      .get(taskId, requestId);
    return row ? decode(row) : undefined;
  }

  latest(taskId: string): StoredIntent | undefined {
    const row = this.db
      .prepare(
        `SELECT d.* FROM delivery_intents d WHERE d.taskId=? AND (NOT EXISTS(SELECT 1 FROM tasks WHERE id=d.taskId) OR d.candidateId=(SELECT json_extract(snapshot,'$.candidateId') FROM tasks WHERE id=d.taskId)) ORDER BY rowid DESC LIMIT 1`,
      )
      .get(taskId);
    return row ? decode(row) : undefined;
  }

  pending(): StoredIntent[] {
    return this.db
      .prepare(
        `
      SELECT * FROM delivery_intents WHERE status = ? ORDER BY taskId
    `,
      )
      .all(IntentStatus.PENDING)
      .map(decode);
  }

  directoryFileProgress(intent: DeliveryIntent, path: string) {
    const row = this.db
      .prepare(
        'SELECT started, applied FROM directory_delivery_files WHERE taskId = ? AND requestId = ? AND path = ?',
      )
      .get(intent.taskId, intent.requestId, path);
    return { started: row?.started === 1, applied: row?.applied === 1 };
  }

  recordDirectoryFile(intent: DeliveryIntent, path: string, applied: boolean) {
    this.db
      .prepare(
        `INSERT INTO directory_delivery_files (taskId, requestId, path, started, applied)
       VALUES (?, ?, ?, 1, ?)
       ON CONFLICT(taskId, requestId, path) DO UPDATE SET applied = MAX(applied, excluded.applied)`,
      )
      .run(intent.taskId, intent.requestId, path, Number(applied));
  }

  directoryWriteStarted(intent: DeliveryIntent): boolean {
    return Boolean(
      this.db
        .prepare(
          'SELECT 1 FROM directory_delivery_files WHERE taskId = ? AND requestId = ? LIMIT 1',
        )
        .get(intent.taskId, intent.requestId),
    );
  }

  directoryConflict(intent: DeliveryIntent): string | null {
    const row = this.db
      .prepare(
        'SELECT path FROM directory_delivery_conflicts WHERE taskId = ? AND requestId = ?',
      )
      .get(intent.taskId, intent.requestId);
    return typeof row?.path === 'string' ? row.path : null;
  }

  markDirectoryConflict(intent: DeliveryIntent, path: string): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          'INSERT OR REPLACE INTO directory_delivery_conflicts (taskId, requestId, path) VALUES (?, ?, ?)',
        )
        .run(intent.taskId, intent.requestId, path);
      this.settle(intent.taskId, intent.requestId, IntentStatus.CONFLICT);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  settle(
    taskId: string,
    requestId: string,
    status: Exclude<IntentStatus, IntentStatus.PENDING>,
  ): void {
    const result = this.db
      .prepare(
        `
      UPDATE delivery_intents SET status = ?
      WHERE taskId = ? AND requestId = ? AND status IN (?, ?)
    `,
      )
      .run(status, taskId, requestId, IntentStatus.PENDING, status);
    if (result.changes !== 1) {
      throw new Error(
        'Delivery intent is missing or already settled differently.',
      );
    }
  }

  close(): void {
    this.db.close();
  }
}
