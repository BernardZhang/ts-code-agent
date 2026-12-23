import { randomUUID } from 'node:crypto';
import { WorkspaceMode } from './workspace-contract.js';
import type { ResolvedWorkspace } from './workspace.js';
import { isAbsolute } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { DeliverySnapshot } from '@ts-code-agent/code-agent';
import { z } from 'zod';
import { IntentStatus } from './delivery-intents.js';
import type { DirectoryTarget } from './directory-path.js';
import { openHostState } from './host-state-db.js';

const id = z.string().min(1).max(128);
const oid = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u);
const revision = z.number().int().nonnegative();
const taskInput = z.string().trim().min(1).max(2048);
const taskSummarySchema = z.strictObject({
  taskId: id,
  goal: taskInput.nullable(),
  projectId: z.uuid().nullable(),
});
const projectSchema = z.strictObject({
  id: z.uuid(),
  name: z.string().trim().min(1).max(120),
  path: z.string().refine(isAbsolute),
  mode: z.enum(WorkspaceMode),
  identity: z.string().regex(/^\d+:\d+$/u),
});
function readProject(row: unknown) {
  const { id, name, path, mode, identity } = projectSchema.parse(row);
  return { id, name, workspace: { path, mode, identity } };
}
const inputTokensSchema = z.array(z.number().int().nonnegative().nullable());
const feedbackSchema = z.strictObject({
  candidateId: id,
  text: taskInput,
  inputTokens: z.string().nullable(),
});
function readInputTokens(value: unknown) {
  return typeof value === 'string'
    ? { inputTokens: inputTokensSchema.parse(JSON.parse(value)) }
    : {};
}
const snapshotSchema = z.strictObject({
  revision,
  candidateId: id,
  tree: oid,
  reviewItemIds: z.array(id),
  reviewDetails: z
    .array(
      z.strictObject({
        id,
        path: z.string().min(1).max(4096),
        header: z.string().max(512).nullable(),
        line: revision,
      }),
    )
    .optional(),
  patchDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/u)
    .optional(),
  reviewedItemIds: z.array(id),
  policyId: id,
  requiredCheckIds: z.array(id),
  verification: z
    .strictObject({
      candidateId: id,
      tree: oid,
      policyId: id,
      attemptId: id,
      running: z.boolean(),
      passedCheckIds: z.array(id),
      report: z
        .strictObject({
          exitCode: z.number().int().nullable(),
          elapsedMs: z.number().int().nonnegative().nullable(),
          output: z.string().max(65536),
        })
        .optional(),
    })
    .nullable(),
  unresolvedConflict: z.boolean(),
});
const directorySchema = z.strictObject({
  path: z.string().refine(isAbsolute),
  identity: z.string().regex(/^\d+:\d+$/u),
  excludedState: z.string().refine(isAbsolute).optional(),
});
const rowSchema = z.strictObject({
  root: z.string().refine(isAbsolute),
  parent: oid,
  expected: oid.nullable(),
  revision,
  snapshot: z.string(),
  directory: z.string().nullable(),
});

export interface RegisteredTask {
  root: string;
  parent: string;
  expected: string | null;
  snapshot: DeliverySnapshot;
  directory?: DirectoryTarget;
}

function serialize(snapshot: DeliverySnapshot) {
  const data = JSON.stringify(snapshotSchema.parse(snapshot));
  if (Buffer.byteLength(data) > 1024 * 1024) {
    throw new RangeError('Task snapshot exceeds byte limit.');
  }
  return data;
}

export class TaskStateStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = openHostState(path);
  }

  register(
    taskId: string,
    task: RegisteredTask,
    goal?: string,
    projectId?: string,
    inputTokens?: (number | null)[],
  ): void {
    const row = rowSchema.parse({
      root: task.root,
      parent: task.parent,
      expected: task.expected,
      directory: task.directory
        ? JSON.stringify(directorySchema.parse(task.directory))
        : null,
      revision: task.snapshot.revision,
      snapshot: serialize(task.snapshot),
    });
    if (!/^[a-z0-9][a-z0-9-]{0,79}$/u.test(taskId) || row.revision !== 0) {
      throw new TypeError('Invalid new task identity or revision.');
    }
    this.withTaskInput(taskId, task.snapshot, goal, inputTokens, () => {
      this.db
        .prepare(
          `
        INSERT INTO tasks (id, root, parent, expected, revision, snapshot, directory)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `,
        )
        .run(
          taskId,
          row.root,
          row.parent,
          row.expected,
          row.revision,
          row.snapshot,
          row.directory,
        );
      if (projectId) {
        this.db
          .prepare(
            'INSERT INTO task_projects (taskId, projectId) VALUES (?, ?)',
          )
          .run(taskId, projectId);
      }
    });
  }

  list() {
    return this.db
      .prepare(
        `
        SELECT tasks.id AS taskId, input.text AS goal, task_projects.projectId
        FROM tasks LEFT JOIN task_inputs AS input
          ON input.taskId = tasks.id AND input.revision = 0
        LEFT JOIN task_projects ON task_projects.taskId = tasks.id
        ORDER BY tasks.id LIMIT 200
        `,
      )
      .all()
      .map((row) => {
        const { projectId, ...task } = taskSummarySchema.parse(row);
        return { ...task, ...(projectId ? { projectId } : {}) };
      });
  }

  createProject(name: string, workspace: ResolvedWorkspace) {
    const record = projectSchema.parse({
      id: randomUUID(),
      name,
      ...workspace,
    });
    const { id, path, mode, identity } = record;
    this.db
      .prepare(
        'INSERT INTO projects (id, name, path, mode, identity) VALUES (?, ?, ?, ?, ?)',
      )
      .run(id, record.name, path, mode, identity);
    return readProject(record);
  }

  updateProject(id: string, name: string, workspace?: ResolvedWorkspace) {
    const existing = this.project(id);
    if (!existing) {
      return undefined;
    }
    const nextWorkspace = workspace ?? existing.workspace;
    const record = projectSchema.parse({
      id,
      name,
      ...nextWorkspace,
    });
    this.db
      .prepare(
        'UPDATE projects SET name = ?, path = ?, mode = ?, identity = ? WHERE id = ?',
      )
      .run(record.name, record.path, record.mode, record.identity, id);
    return readProject(record);
  }

  deleteProject(id: string): boolean {
    const existing = this.project(id);
    if (!existing) {
      return false;
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM task_projects WHERE projectId = ?').run(id);
      this.db.prepare('DELETE FROM projects WHERE id = ?').run(id);
      this.db.exec('COMMIT');
      return true;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  projects() {
    return this.db
      .prepare(
        'SELECT id, name, path, mode, identity FROM projects ORDER BY name COLLATE NOCASE, id',
      )
      .all()
      .map(readProject);
  }

  project(id: string) {
    const row = this.db
      .prepare(
        'SELECT id, name, path, mode, identity FROM projects WHERE id = ?',
      )
      .get(id);
    return row ? readProject(row) : undefined;
  }

  projectForTask(taskId: string) {
    const row = this.db
      .prepare(
        'SELECT p.id, p.name, p.path, p.mode, p.identity FROM task_projects t JOIN projects p ON p.id = t.projectId WHERE t.taskId = ?',
      )
      .get(taskId);
    return row ? readProject(row) : undefined;
  }

  conversation(taskId: string) {
    const goal = this.db
      .prepare(
        'SELECT text, inputTokens FROM task_inputs WHERE taskId = ? AND revision = 0',
      )
      .get(taskId);
    const feedback = this.db
      .prepare(
        'SELECT candidateId, text, inputTokens FROM task_inputs WHERE taskId = ? AND revision > 0 ORDER BY revision',
      )
      .all(taskId)
      .map((row) => {
        const { inputTokens, ...feedback } = feedbackSchema.parse(row);
        return { ...feedback, ...readInputTokens(inputTokens) };
      });
    return {
      goal: goal ? taskInput.parse(goal.text) : null,
      ...readInputTokens(goal?.inputTokens),
      feedback,
    };
  }

  read(taskId: string): RegisteredTask {
    const data = this.db
      .prepare(
        `
      SELECT root, parent, expected, revision, snapshot, directory FROM tasks WHERE id = ?
    `,
      )
      .get(taskId);
    if (!data) {
      throw new Error('Task is not registered.');
    }
    const row = rowSchema.parse(data);
    const snapshot = snapshotSchema.parse(JSON.parse(row.snapshot));
    if (row.revision !== snapshot.revision) {
      throw new Error('Stored task revision mismatch.');
    }
    return {
      root: row.root,
      parent: row.parent,
      expected: row.expected,
      snapshot,
      ...(row.directory
        ? { directory: directorySchema.parse(JSON.parse(row.directory)) }
        : {}),
    };
  }

  history(taskId: string): DeliverySnapshot[] {
    return this.db
      .prepare(
        'SELECT snapshot FROM candidate_history WHERE taskId = ? ORDER BY revision DESC LIMIT 20',
      )
      .all(taskId)
      .map((row) =>
        snapshotSchema.parse(JSON.parse(z.string().parse(row.snapshot))),
      );
  }

  historicalCandidate(
    taskId: string,
    candidateId: string,
  ): DeliverySnapshot | undefined {
    const row = this.db
      .prepare(
        'SELECT snapshot FROM candidate_history WHERE taskId = ? AND candidateId = ?',
      )
      .get(taskId, candidateId);
    return (
      row && snapshotSchema.parse(JSON.parse(z.string().parse(row.snapshot)))
    );
  }

  update(
    taskId: string,
    expectedRevision: number,
    snapshot: DeliverySnapshot,
    feedback?: string,
    inputTokens?: (number | null)[],
  ): void {
    const data = serialize(snapshot);
    if (snapshot.revision !== expectedRevision + 1) {
      throw new TypeError('Next task revision must advance by one.');
    }
    this.withTaskInput(taskId, snapshot, feedback, inputTokens, () => {
      const result = this.db
        .prepare(
          `
        UPDATE tasks SET revision = ?, snapshot = ?
        WHERE id = ? AND revision = ?
        AND NOT EXISTS (
          SELECT 1 FROM delivery_intents AS d WHERE d.taskId = tasks.id AND (
            d.status IN (?, ?) OR (d.status = ? AND EXISTS (
              SELECT 1 FROM directory_delivery_files AS f
              WHERE f.taskId = d.taskId AND f.requestId = d.requestId
            ))
          )
        )
      `,
        )
        .run(
          snapshot.revision,
          data,
          taskId,
          expectedRevision,
          IntentStatus.PENDING,
          IntentStatus.PUBLISHED,
          IntentStatus.CONFLICT,
        );
      if (result.changes !== 1) {
        throw new Error(
          'Task revision is stale, missing, or delivery is pending.',
        );
      }
    });
  }

  private withTaskInput(
    taskId: string,
    snapshot: DeliverySnapshot,
    input: string | undefined,
    inputTokens: (number | null)[] | undefined,
    write: () => void,
  ): void {
    if (input === undefined) {
      write();
      return;
    }
    const text = taskInput.parse(input);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      write();
      this.db
        .prepare(
          'INSERT INTO task_inputs (taskId, revision, candidateId, text, inputTokens) VALUES (?, ?, ?, ?, ?)',
        )
        .run(
          taskId,
          snapshot.revision,
          snapshot.candidateId,
          text,
          inputTokens?.length
            ? JSON.stringify(inputTokensSchema.parse(inputTokens))
            : null,
        );
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  reserveCandidate(root: string, candidateId: string, tree: string): void {
    this.db
      .prepare(
        'INSERT INTO candidate_reservations (root, id, tree) VALUES (?, ?, ?)',
      )
      .run(
        rowSchema.shape.root.parse(root),
        id.parse(candidateId),
        oid.parse(tree),
      );
  }

  forgetCandidate(root: string, candidateId: string): void {
    this.db
      .prepare('DELETE FROM candidate_reservations WHERE root = ? AND id = ?')
      .run(root, candidateId);
  }

  orphanedCandidates() {
    const resource = z.strictObject({
      root: rowSchema.shape.root,
      id,
      tree: oid,
    });
    return this.db
      .prepare(
        `
      SELECT root, id, tree FROM candidate_reservations AS c
      WHERE NOT EXISTS (
        SELECT 1 FROM tasks WHERE root = c.root AND json_extract(snapshot, '$.candidateId') = c.id
      ) AND NOT EXISTS (
        SELECT 1 FROM candidate_history h JOIN tasks t ON t.id = h.taskId
        WHERE t.root = c.root AND h.candidateId = c.id
      ) AND NOT EXISTS (
        SELECT 1 FROM delivery_intents d JOIN tasks t ON t.id = d.taskId
        WHERE t.root = c.root AND d.candidateId = c.id
      )
    `,
      )
      .all()
      .map((row) => resource.parse(row));
  }

  rememberValidationResource(id: string, socket: string): void {
    this.db
      .prepare('INSERT INTO validation_resources (id, socket) VALUES (?, ?)')
      .run(z.uuid().parse(id), rowSchema.shape.root.parse(socket));
  }

  validationResources(): { id: string; socket: string }[] {
    const schema = z.strictObject({
      id: z.uuid(),
      socket: rowSchema.shape.root,
    });
    return this.db
      .prepare('SELECT id, socket FROM validation_resources ORDER BY id')
      .all()
      .map((row) => schema.parse(row));
  }

  forgetValidationResource(id: string): void {
    this.db.prepare('DELETE FROM validation_resources WHERE id = ?').run(id);
  }

  recoverInterruptedVerification(): void {
    this.db.exec(`
      UPDATE tasks
      SET revision = revision + 1,
        snapshot = json_set(snapshot,
          '$.revision', revision + 1,
          '$.verification.running', json('false'),
          '$.verification.passedCheckIds', json('[]'),
          '$.verification.report', json_object('exitCode', NULL, 'elapsedMs', NULL, 'output', '')
        )
      WHERE json_extract(snapshot, '$.verification.running') = 1
    `);
  }

  close(): void {
    this.db.close();
  }
}
