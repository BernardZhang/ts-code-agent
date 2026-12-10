import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { openHostState } from './host-state-db.js';

export enum ActivityStatus {
  RUNNING = 'running',
  STOPPING = 'stopping',
  COMPLETED = 'completed',
  FAILED = 'failed',
  CANCELLED = 'cancelled',
  INTERRUPTED = 'interrupted',
}

const rowSchema = z.strictObject({
  seq: z.number().int(),
  id: z.uuid(),
  label: z.string(),
  status: z.enum(ActivityStatus),
  at: z.number().int(),
});

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') {
      return false;
    }
    throw error;
  }
}

export class ActivityJournal {
  readonly hostId = randomUUID();
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = openHostState(path);
    try {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const owner = this.db
          .prepare('SELECT pid FROM host_owner WHERE id = 1')
          .get();
        if (owner && isAlive(z.number().int().positive().parse(owner.pid))) {
          throw new Error('Host database is already in use.');
        }
        this.db
          .prepare(
            'INSERT OR REPLACE INTO host_owner (id, token, pid) VALUES (1, ?, ?)',
          )
          .run(this.hostId, process.pid);
        this.db
          .prepare(
            `
          INSERT INTO activity_events (id, label, status, at)
          SELECT id, label, ?, ? FROM activity_active ORDER BY id
        `,
          )
          .run(ActivityStatus.INTERRUPTED, Date.now());
        this.db.exec('DELETE FROM activity_active');
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  write(
    id: string,
    label: string,
    status: ActivityStatus,
    lifecycle?: 'begin' | 'end',
  ) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (lifecycle === 'begin') {
        this.db
          .prepare('INSERT INTO activity_active (id, label) VALUES (?, ?)')
          .run(id, label);
      } else if (lifecycle === 'end') {
        this.db.prepare('DELETE FROM activity_active WHERE id = ?').run(id);
      }
      this.db
        .prepare(
          'INSERT INTO activity_events (id, label, status, at) VALUES (?, ?, ?, ?)',
        )
        .run(id, label.slice(0, 200), status, Date.now());
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  events() {
    return this.db
      .prepare(
        'SELECT seq, id, label, status, at FROM activity_events ORDER BY seq',
      )
      .all()
      .map((row) => rowSchema.parse(row));
  }

  close() {
    this.db
      .prepare('DELETE FROM host_owner WHERE id = 1 AND token = ?')
      .run(this.hostId);
    this.db.close();
  }
}
