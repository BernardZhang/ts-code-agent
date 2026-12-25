import { ConversationLedger } from './conversations/conversation-ledger.js';
import { randomUUID } from 'node:crypto';
import { WorkspaceMode } from './workspace-contract.js';
import type { ResolvedWorkspace } from './workspace.js';
import { isAbsolute } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  CANDIDATE_GOAL_BYTE_LIMIT,
  type DeliverySnapshot,
} from '@ts-code-agent/code-agent';
import { z } from 'zod';
import { IntentStatus } from './delivery-intents.js';
import type { DirectoryTarget } from './directory-path.js';
import { openHostState } from './host-state-db.js';
import {
  TaskTurnKind,
  taskTurnSchema,
  type TaskTurn,
  DirectCheckpointStatus,
  DirectValidationStatus,
  ExecutionMode,
  projectGrantSummarySchema,
  ValidationChannel,
  validationPresetSchema,
  type DirectChallenge,
  type ProjectGrantSummary,
  type UpdateProjectExecutionInput,
  type ValidationPreset,
} from './ui-contract.js';
import { ChangeKind } from './workspace-contract.js';

export interface ProjectExecutionConfigRecord {
  projectId: string;
  executionMode: ExecutionMode;
  configRevision: number;
  maxRepairs: number;
  preset: ValidationPreset | null;
  grantSummary: ProjectGrantSummary | null;
}

export interface TaskExecutionModeRecord {
  taskId: string;
  executionMode: ExecutionMode;
  projectConfigRevision: number;
  workspaceIdentity: string;
  runRequestId: string | null;
}

export enum ProjectMutationConflictKind {
  NOT_FOUND = 'not_found',
  STALE_REVISION = 'stale_revision',
  PENDING_OPERATION = 'pending_operation',
}

export type ProjectMutationResult<T> =
  | { ok: true; value: T }
  | { ok: false; kind: ProjectMutationConflictKind };

export interface DirectCheckpointFileRecord {
  checkpointId: string;
  path: string;
  kind: ChangeKind;
  beforeMode: number | null;
  afterMode: number | null;
  backupSlot: string | null;
  started: boolean;
  applied: boolean;
}

export interface DirectCheckpointRecord {
  checkpointId: string;
  taskId: string;
  operationId: string;
  direction: 'write' | 'undo';
  root: string;
  rootIdentity: string;
  beforeTree: string;
  afterTree: string;
  status: DirectCheckpointStatus;
  conflictPath: string | null;
  backupDir: string | null;
  createdDirs: string[];
  createdAt: number;
  files: DirectCheckpointFileRecord[];
}

export interface DirectValidationReportRecord {
  attemptId?: string;
  argv?: string[];
  taskId: string;
  checkpointId: string;
  channel: ValidationChannel;
  status: DirectValidationStatus;
  summary: string;
  exitCode: number | null;
  elapsedMs: number | null;
  output: string;
  truncated: boolean;
  remainingRepairs: number;
  entryPath: string | null;
  challenge: DirectChallenge | null;
  updatedAt: number;
}

const executionConfigRowSchema = z.strictObject({
  projectId: z.string(),
  executionMode: z.enum(ExecutionMode),
  configRevision: z.number().int().nonnegative(),
  maxRepairs: z.number().int().min(0).max(3),
  presetJson: z.string().nullable(),
  grantJson: z.string().nullable(),
});

const taskExecutionRowSchema = z.strictObject({
  taskId: z.string(),
  executionMode: z.enum(ExecutionMode),
  projectConfigRevision: z.number().int().nonnegative(),
  workspaceIdentity: z.string(),
  runRequestId: z.string().nullable(),
});

const id = z.string().min(1).max(128);
const oid = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u);
const revision = z.number().int().nonnegative();
const taskInput = z
  .string()
  .trim()
  .min(1)
  .refine(
    (value) => Buffer.byteLength(value, 'utf8') <= CANDIDATE_GOAL_BYTE_LIMIT,
    { message: `Task input exceeds ${CANDIDATE_GOAL_BYTE_LIMIT} UTF-8 bytes.` },
  );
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

interface TurnMetadata {
  onPersist?: () => void;
  reply?: string;
  turnChanges?: TaskTurn['turnChanges'];
  trimmed?: boolean;
  kind?: TaskTurnKind;
  draftId?: string;
  publishedCommit?: string;
}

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

  openConversationLedger(hostId: string) {
    const ledger = new ConversationLedger(this.db, hostId);
    ledger.migrate();
    return ledger;
  }

  turns(taskId: string): TaskTurn[] {
    return this.db
      .prepare('SELECT seq,data FROM task_turns WHERE taskId=? ORDER BY seq')
      .all(taskId)
      .map((row) =>
        taskTurnSchema.parse({
          ...JSON.parse(String(row.data)),
          turnSeq: row.seq,
        }),
      );
  }
  appendTurn(taskId: string, turn: Omit<TaskTurn, 'turnSeq'>) {
    this.db
      .prepare('INSERT INTO task_turns(taskId,data) VALUES(?,?)')
      .run(taskId, JSON.stringify(turn));
  }
  draftTurns(draft: string, scope: string): TaskTurn[] {
    this.db
      .prepare('DELETE FROM draft_turns WHERE created < ?')
      .run(Date.now() - 7 * 86400000);
    return this.db
      .prepare(
        'SELECT seq,data FROM draft_turns WHERE draft=? AND scope=? ORDER BY seq',
      )
      .all(draft, scope)
      .map((row) =>
        taskTurnSchema.parse({
          ...JSON.parse(String(row.data)),
          turnSeq: row.seq,
        }),
      );
  }
  appendDraft(draft: string, scope: string, turn: Omit<TaskTurn, 'turnSeq'>) {
    this.db
      .prepare(
        'INSERT INTO draft_turns(draft,scope,data,created) VALUES(?,?,?,?)',
      )
      .run(draft, scope, JSON.stringify(turn), Date.now());
    this.db.exec(
      'DELETE FROM draft_turns WHERE seq IN (SELECT seq FROM draft_turns ORDER BY seq DESC LIMIT -1 OFFSET 4096)',
    );
  }
  runResult(id: string) {
    return this.db
      .prepare('SELECT fingerprint,status,body FROM run_results WHERE id=?')
      .get(id);
  }
  saveResult(id: string, fingerprint: string, status: number, body: string) {
    this.db
      .prepare('INSERT INTO run_results VALUES(?,?,?,?)')
      .run(id, fingerprint, status, body);
  }
  archivedParent(taskId: string, candidateId: string) {
    return z
      .string()
      .nullable()
      .optional()
      .parse(
        this.db
          .prepare(
            'SELECT parent FROM candidate_history WHERE taskId=? AND candidateId=?',
          )
          .get(taskId, candidateId)?.parent,
      );
  }

  register(
    taskId: string,
    task: RegisteredTask,
    goal?: string,
    projectId?: string,
    inputTokens?: (number | null)[],
    meta?: TurnMetadata,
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
    this.withTaskInput(
      taskId,
      task.snapshot,
      goal,
      inputTokens,
      () => {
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
        if (meta?.draftId) {
          this.db
            .prepare(
              'INSERT INTO task_turns(taskId,data) SELECT ?,data FROM draft_turns WHERE draft=? AND scope=? ORDER BY seq',
            )
            .run(taskId, meta.draftId, projectId ?? '');
          this.db
            .prepare('DELETE FROM draft_turns WHERE draft=? AND scope=?')
            .run(meta.draftId, projectId ?? '');
        }
      },
      meta,
    );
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

  updateProject(
    id: string,
    name: string,
    workspace?: ResolvedWorkspace,
    expectedConfigRevision?: number,
  ): ProjectMutationResult<ReturnType<typeof readProject>> {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.project(id);
      if (!existing) {
        this.db.exec('ROLLBACK');
        return { ok: false, kind: ProjectMutationConflictKind.NOT_FOUND };
      }
      const config = this.getProjectExecutionConfig(id);
      if (
        expectedConfigRevision !== undefined &&
        config.configRevision !== expectedConfigRevision
      ) {
        this.db.exec('ROLLBACK');
        return { ok: false, kind: ProjectMutationConflictKind.STALE_REVISION };
      }
      const isRebind =
        workspace !== undefined &&
        (workspace.path !== existing.workspace.path ||
          workspace.identity !== existing.workspace.identity);
      if (
        isRebind &&
        this.hasPendingOperationsForRoot(existing.workspace.path)
      ) {
        this.db.exec('ROLLBACK');
        return {
          ok: false,
          kind: ProjectMutationConflictKind.PENDING_OPERATION,
        };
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
      if (isRebind) {
        const nextRev = config.configRevision + 1;
        this.db
          .prepare(
            `INSERT INTO project_execution_configs (projectId, executionMode, configRevision, maxRepairs, presetJson, grantJson)
             VALUES (?, ?, ?, ?, NULL, NULL)
             ON CONFLICT(projectId) DO UPDATE SET
               configRevision = excluded.configRevision,
               presetJson = NULL,
               grantJson = NULL`,
          )
          .run(id, config.executionMode, nextRev, config.maxRepairs);
      }
      this.db.exec('COMMIT');
      return { ok: true, value: readProject(record) };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  deleteProject(id: string): ProjectMutationResult<true> {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.project(id);
      if (!existing) {
        this.db.exec('ROLLBACK');
        return { ok: false, kind: ProjectMutationConflictKind.NOT_FOUND };
      }
      if (this.hasPendingOperationsForRoot(existing.workspace.path)) {
        this.db.exec('ROLLBACK');
        return {
          ok: false,
          kind: ProjectMutationConflictKind.PENDING_OPERATION,
        };
      }
      this.db.prepare('DELETE FROM task_projects WHERE projectId = ?').run(id);
      this.db.prepare('DELETE FROM projects WHERE id = ?').run(id);
      this.db.exec('COMMIT');
      return { ok: true, value: true };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  hasPendingOperationsForRoot(rootPath: string): boolean {
    const pendingDirect = this.db
      .prepare(
        'SELECT 1 FROM direct_checkpoints WHERE root = ? AND status IN (?, ?) LIMIT 1',
      )
      .get(
        rootPath,
        DirectCheckpointStatus.PENDING,
        DirectCheckpointStatus.CONFLICT,
      );
    if (pendingDirect) {
      return true;
    }
    const pendingDelivery = this.db
      .prepare(
        `SELECT 1 FROM delivery_intents di
         JOIN tasks t ON t.id = di.taskId
         WHERE di.status = ? AND (t.root = ? OR json_extract(t.directory, '$.path') = ?)
         LIMIT 1`,
      )
      .get(IntentStatus.PENDING, rootPath, rootPath);
    return Boolean(pendingDelivery);
  }

  getProjectExecutionConfig(projectId: string): ProjectExecutionConfigRecord {
    const row = this.db
      .prepare(
        'SELECT projectId, executionMode, configRevision, maxRepairs, presetJson, grantJson FROM project_execution_configs WHERE projectId = ?',
      )
      .get(projectId);
    if (!row) {
      return {
        projectId,
        executionMode: ExecutionMode.ISOLATED_REVIEW,
        configRevision: 0,
        maxRepairs: 1,
        preset: null,
        grantSummary: null,
      };
    }
    const parsed = executionConfigRowSchema.parse(row);
    return {
      projectId: parsed.projectId,
      executionMode: parsed.executionMode,
      configRevision: parsed.configRevision,
      maxRepairs: parsed.maxRepairs,
      preset: parsed.presetJson
        ? validationPresetSchema.parse(JSON.parse(parsed.presetJson))
        : null,
      grantSummary: parsed.grantJson
        ? projectGrantSummarySchema.parse(JSON.parse(parsed.grantJson))
        : null,
    };
  }

  updateProjectExecutionConfig(
    projectId: string,
    input: UpdateProjectExecutionInput,
  ): ProjectMutationResult<ProjectExecutionConfigRecord> {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.project(projectId);
      if (!existing) {
        this.db.exec('ROLLBACK');
        return { ok: false, kind: ProjectMutationConflictKind.NOT_FOUND };
      }
      const current = this.getProjectExecutionConfig(projectId);
      if (current.configRevision !== input.expectedConfigRevision) {
        this.db.exec('ROLLBACK');
        return { ok: false, kind: ProjectMutationConflictKind.STALE_REVISION };
      }
      const nextMode = input.executionMode ?? current.executionMode;
      const nextMaxRepairs = input.maxRepairs ?? current.maxRepairs;
      const presetChanged = input.preset !== undefined;
      const nextPreset = presetChanged
        ? (input.preset ?? null)
        : current.preset;
      const nextGrant =
        input.revokeGrant || presetChanged ? null : current.grantSummary;
      const nextRev = current.configRevision + 1;

      this.db
        .prepare(
          `INSERT INTO project_execution_configs (projectId, executionMode, configRevision, maxRepairs, presetJson, grantJson)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(projectId) DO UPDATE SET
             executionMode = excluded.executionMode,
             configRevision = excluded.configRevision,
             maxRepairs = excluded.maxRepairs,
             presetJson = excluded.presetJson,
             grantJson = excluded.grantJson`,
        )
        .run(
          projectId,
          nextMode,
          nextRev,
          nextMaxRepairs,
          nextPreset ? JSON.stringify(nextPreset) : null,
          nextGrant ? JSON.stringify(nextGrant) : null,
        );
      this.db.exec('COMMIT');
      return {
        ok: true,
        value: {
          projectId,
          executionMode: nextMode,
          configRevision: nextRev,
          maxRepairs: nextMaxRepairs,
          preset: nextPreset,
          grantSummary: nextGrant,
        },
      };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  setProjectGrant(projectId: string, grant: ProjectGrantSummary | null): void {
    const current = this.getProjectExecutionConfig(projectId);
    this.db
      .prepare(
        `INSERT INTO project_execution_configs (projectId, executionMode, configRevision, maxRepairs, presetJson, grantJson)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(projectId) DO UPDATE SET grantJson = excluded.grantJson`,
      )
      .run(
        projectId,
        current.executionMode,
        current.configRevision,
        current.maxRepairs,
        current.preset ? JSON.stringify(current.preset) : null,
        grant ? JSON.stringify(grant) : null,
      );
  }

  lockTaskExecutionMode(
    taskId: string,
    executionMode: ExecutionMode,
    projectConfigRevision: number,
    workspaceIdentity: string,
    runRequestId?: string,
  ): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO task_execution_modes (taskId, executionMode, projectConfigRevision, workspaceIdentity, runRequestId)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        taskId,
        executionMode,
        projectConfigRevision,
        workspaceIdentity,
        runRequestId ?? null,
      );
  }

  getTaskExecutionMode(taskId: string): TaskExecutionModeRecord {
    const row = this.db
      .prepare(
        'SELECT taskId, executionMode, projectConfigRevision, workspaceIdentity, runRequestId FROM task_execution_modes WHERE taskId = ?',
      )
      .get(taskId);
    if (!row) {
      return {
        taskId,
        executionMode: ExecutionMode.ISOLATED_REVIEW,
        projectConfigRevision: 0,
        workspaceIdentity: '',
        runRequestId: null,
      };
    }
    return taskExecutionRowSchema.parse(row);
  }

  findDirectRunRequest(
    runRequestId: string,
  ): { taskId: string; revision: number } | undefined {
    const row = this.db
      .prepare(
        'SELECT taskId, revision FROM direct_run_requests WHERE runRequestId = ?',
      )
      .get(runRequestId) as { taskId: string; revision: number } | undefined;
    return row;
  }

  recordDirectRunRequest(
    runRequestId: string,
    taskId: string,
    revision: number,
  ): void {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO direct_run_requests (runRequestId, taskId, revision) VALUES (?, ?, ?)',
      )
      .run(runRequestId, taskId, revision);
  }

  createDirectCheckpoint(input: {
    checkpointId: string;
    taskId: string;
    operationId: string;
    direction: 'write' | 'undo';
    root: string;
    rootIdentity: string;
    beforeTree: string;
    afterTree: string;
    backupDir: string | null;
    createdDirs: readonly string[];
    files: readonly {
      path: string;
      kind: ChangeKind;
      beforeMode: number | null;
      afterMode: number | null;
      backupSlot: string | null;
    }[];
  }): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          `INSERT INTO direct_checkpoints (
            checkpointId, taskId, operationId, direction, root, rootIdentity,
            beforeTree, afterTree, status, conflictPath, backupDir, createdDirsJson, createdAt
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
        )
        .run(
          input.checkpointId,
          input.taskId,
          input.operationId,
          input.direction,
          input.root,
          input.rootIdentity,
          input.beforeTree,
          input.afterTree,
          DirectCheckpointStatus.PENDING,
          input.backupDir,
          JSON.stringify(input.createdDirs),
          Date.now(),
        );
      const insertFile = this.db.prepare(
        `INSERT INTO direct_checkpoint_files (
          checkpointId, path, kind, beforeMode, afterMode, backupSlot, started, applied
        ) VALUES (?, ?, ?, ?, ?, ?, 0, 0)`,
      );
      for (const file of input.files) {
        insertFile.run(
          input.checkpointId,
          file.path,
          file.kind,
          file.beforeMode,
          file.afterMode,
          file.backupSlot,
        );
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  updateDirectCheckpointCreatedDirs(
    checkpointId: string,
    createdDirs: readonly string[],
  ): void {
    this.db
      .prepare(
        'UPDATE direct_checkpoints SET createdDirsJson = ? WHERE checkpointId = ?',
      )
      .run(JSON.stringify(createdDirs), checkpointId);
  }

  markDirectFileStarted(checkpointId: string, path: string): void {
    this.db
      .prepare(
        'UPDATE direct_checkpoint_files SET started = 1 WHERE checkpointId = ? AND path = ?',
      )
      .run(checkpointId, path);
  }

  markDirectFileApplied(checkpointId: string, path: string): void {
    this.db
      .prepare(
        'UPDATE direct_checkpoint_files SET applied = 1 WHERE checkpointId = ? AND path = ?',
      )
      .run(checkpointId, path);
  }

  settleDirectCheckpoint(
    checkpointId: string,
    status: DirectCheckpointStatus,
    conflictPath: string | null = null,
  ): void {
    this.db
      .prepare(
        'UPDATE direct_checkpoints SET status = ?, conflictPath = ? WHERE checkpointId = ?',
      )
      .run(status, conflictPath, checkpointId);
  }

  private hydrateCheckpoint(
    row: Record<string, unknown>,
  ): DirectCheckpointRecord {
    const checkpointId = String(row.checkpointId);
    const fileRows = this.db
      .prepare(
        'SELECT checkpointId, path, kind, beforeMode, afterMode, backupSlot, started, applied FROM direct_checkpoint_files WHERE checkpointId = ? ORDER BY path',
      )
      .all(checkpointId) as Record<string, unknown>[];
    return {
      checkpointId,
      taskId: String(row.taskId),
      operationId: String(row.operationId),
      direction: row.direction === 'undo' ? 'undo' : 'write',
      root: String(row.root),
      rootIdentity: String(row.rootIdentity),
      beforeTree: String(row.beforeTree),
      afterTree: String(row.afterTree),
      status: row.status as DirectCheckpointStatus,
      conflictPath:
        typeof row.conflictPath === 'string' ? row.conflictPath : null,
      backupDir: typeof row.backupDir === 'string' ? row.backupDir : null,
      createdDirs: JSON.parse(String(row.createdDirsJson)) as string[],
      createdAt: Number(row.createdAt),
      files: fileRows.map((file) => ({
        checkpointId: String(file.checkpointId),
        path: String(file.path),
        kind: file.kind as ChangeKind,
        beforeMode:
          typeof file.beforeMode === 'number' ? file.beforeMode : null,
        afterMode: typeof file.afterMode === 'number' ? file.afterMode : null,
        backupSlot:
          typeof file.backupSlot === 'string' ? file.backupSlot : null,
        started: Number(file.started) === 1,
        applied: Number(file.applied) === 1,
      })),
    };
  }

  getDirectCheckpoint(
    checkpointId: string,
  ): DirectCheckpointRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM direct_checkpoints WHERE checkpointId = ?')
      .get(checkpointId) as Record<string, unknown> | undefined;
    return row ? this.hydrateCheckpoint(row) : undefined;
  }

  latestDirectCheckpoint(taskId: string): DirectCheckpointRecord | undefined {
    const row = this.db
      .prepare(
        'SELECT * FROM direct_checkpoints WHERE taskId = ? ORDER BY createdAt DESC, rowid DESC LIMIT 1',
      )
      .get(taskId) as Record<string, unknown> | undefined;
    return row ? this.hydrateCheckpoint(row) : undefined;
  }

  undoGroup(checkpoint: DirectCheckpointRecord) {
    const rows = this.db
      .prepare('SELECT * FROM direct_checkpoints ORDER BY rowid DESC')
      .all();
    const group: DirectCheckpointRecord[] = [];
    for (const row of rows) {
      if (row.status === DirectCheckpointStatus.UNDONE) {
        continue;
      }
      const root = String(row.root);
      if (
        root !== checkpoint.root &&
        !root.startsWith(checkpoint.root + '/') &&
        !checkpoint.root.startsWith(root + '/')
      ) {
        continue;
      }
      if (!group.length && row.checkpointId !== checkpoint.checkpointId) {
        return null;
      }
      if (
        row.taskId !== checkpoint.taskId ||
        row.status !== DirectCheckpointStatus.APPLIED
      ) {
        return null;
      }
      const record = this.hydrateCheckpoint(row);
      group.unshift(record);
      if (!record.operationId.startsWith('repair-')) {
        return group;
      }
    }
    return null;
  }

  settleUndoGroup(group: DirectCheckpointRecord[]) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const record of group) {
        this.settleDirectCheckpoint(
          record.checkpointId,
          DirectCheckpointStatus.UNDONE,
        );
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  listPendingDirectCheckpoints(): DirectCheckpointRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM direct_checkpoints WHERE status = ?')
      .all(DirectCheckpointStatus.PENDING) as Record<string, unknown>[];
    return rows.map((row) => this.hydrateCheckpoint(row));
  }

  saveDirectValidationReport(report: DirectValidationReportRecord): void {
    const ownTransaction=!this.db.isTransaction;
    if(ownTransaction)this.db.exec('BEGIN IMMEDIATE');
    try{
    const attemptId =
      report.attemptId ?? report.challenge?.challengeId ?? randomUUID();
    const history = { ...report, attemptId };
    this.db
      .prepare(
        'INSERT INTO validation_attempts(taskId,attemptId,reportJson) VALUES(?,?,?) ON CONFLICT(taskId,attemptId) DO UPDATE SET reportJson=excluded.reportJson',
      )
      .run(report.taskId, attemptId, JSON.stringify(history));
    this.db
      .prepare(
        `INSERT INTO direct_validation_reports (
          taskId, checkpointId, channel, status, summary, exitCode, elapsedMs,
          output, truncated, remainingRepairs, entryPath, challengeJson, updatedAt
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(taskId) DO UPDATE SET
          checkpointId = excluded.checkpointId,
          channel = excluded.channel,
          status = excluded.status,
          summary = excluded.summary,
          exitCode = excluded.exitCode,
          elapsedMs = excluded.elapsedMs,
          output = excluded.output,
          truncated = excluded.truncated,
          remainingRepairs = excluded.remainingRepairs,
          entryPath = excluded.entryPath,
          challengeJson = excluded.challengeJson,
          updatedAt = excluded.updatedAt`,
      )
      .run(
        report.taskId,
        report.checkpointId,
        report.channel,
        report.status,
        report.summary,
        report.exitCode,
        report.elapsedMs,
        report.output,
        report.truncated ? 1 : 0,
        report.remainingRepairs,
        report.entryPath,
        report.challenge ? JSON.stringify(report.challenge) : null,
        report.updatedAt,
      );
      if(ownTransaction)this.db.exec('COMMIT');
    }catch(error){
      if(ownTransaction)this.db.exec('ROLLBACK');
      throw error;
    }
  }

  saveVerification(taskId:string,attemptId:string,report:{output:string;exitCode:number|null;elapsedMs:number|null}){
    this.db.prepare('INSERT INTO validation_attempts(taskId,attemptId,reportJson) VALUES(?,?,?)').run(taskId,attemptId,JSON.stringify(report));
  }

  validationOutput(taskId:string,attemptId:string){
    const row=this.db.prepare('SELECT reportJson FROM validation_attempts WHERE taskId=? AND attemptId=?').get(taskId,attemptId);
    if(!row)return undefined;
    return z.object({output:z.string()}).parse(JSON.parse(String(row.reportJson)));
  }

  validationAttempts(
    taskId: string,
    checkpointId: string,
  ): DirectValidationReportRecord[] {
    return this.db
      .prepare(
        "SELECT reportJson FROM validation_attempts WHERE taskId=? AND json_extract(reportJson,'$.checkpointId')=? ORDER BY rowid",
      )
      .all(taskId, checkpointId)
      .map(
        (row) =>
          JSON.parse(String(row.reportJson)) as DirectValidationReportRecord,
      );
  }

  getDirectValidationReport(
    taskId: string,
  ): DirectValidationReportRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM direct_validation_reports WHERE taskId = ?')
      .get(taskId) as Record<string, unknown> | undefined;
    if (!row) {
      return undefined;
    }
    return {
      taskId: String(row.taskId),
      checkpointId: String(row.checkpointId),
      channel: row.channel as ValidationChannel,
      status: row.status as DirectValidationStatus,
      summary: String(row.summary),
      exitCode: typeof row.exitCode === 'number' ? row.exitCode : null,
      elapsedMs: typeof row.elapsedMs === 'number' ? row.elapsedMs : null,
      output: String(row.output),
      truncated: Number(row.truncated) === 1,
      remainingRepairs: Number(row.remainingRepairs),
      entryPath: typeof row.entryPath === 'string' ? row.entryPath : null,
      challenge:
        typeof row.challengeJson === 'string'
          ? (JSON.parse(row.challengeJson) as DirectChallenge)
          : null,
      updatedAt: Number(row.updatedAt),
    };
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
    meta?: TurnMetadata,
  ): void {
    const data = serialize(snapshot);
    if (snapshot.revision !== expectedRevision + 1) {
      throw new TypeError('Next task revision must advance by one.');
    }
    this.withTaskInput(
      taskId,
      snapshot,
      feedback,
      inputTokens,
      () => {
        const result = this.db
          .prepare(
            `
        UPDATE tasks SET revision = ?, snapshot = ?, parent=coalesce(?,parent), expected=coalesce(?,expected)
        WHERE id = ? AND revision = ?
        AND NOT EXISTS (
          SELECT 1 FROM delivery_intents AS d WHERE d.taskId = tasks.id AND (
            d.status = ? OR (d.status = ? AND d.revision=tasks.revision AND d."commit" IS NOT ?) OR (d.status = ? AND EXISTS (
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
            meta?.publishedCommit ?? null,
            meta?.publishedCommit ?? null,
            taskId,
            expectedRevision,
            IntentStatus.PENDING,
            IntentStatus.PUBLISHED,
            meta?.publishedCommit ?? null,
            IntentStatus.CONFLICT,
          );
        if (result.changes !== 1) {
          throw new Error(
            'Task revision is stale, missing, or delivery is pending.',
          );
        }
      },
      meta,
    );
  }

  private withTaskInput(
    taskId: string,
    snapshot: DeliverySnapshot,
    input: string | undefined,
    inputTokens: (number | null)[] | undefined,
    write: () => void,
    meta?: TurnMetadata,
  ): void {
    if (input === undefined) {
      write();
      return;
    }
    const text = taskInput.parse(input);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      write();
      this.appendTurn(taskId, {
        kind:
          meta?.kind ??
          (snapshot.revision === 0
            ? TaskTurnKind.USER_GOAL
            : TaskTurnKind.USER_REVISION),
        text,
        reply: meta?.reply ?? '',
        candidateId: snapshot.candidateId,
        revision: snapshot.revision,
        inputTokens: inputTokens ?? [],
        createdAt: Date.now(),
        turnChanges: meta?.turnChanges ?? [],
        trimmed: meta?.trimmed ?? false,
      });
      if (meta?.kind !== TaskTurnKind.AUTO_REPAIR) {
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
      }
      meta?.onPersist?.();
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  queueExpiredCandidates(taskId: string) {
    if(this.db.prepare('SELECT 1 FROM conversation_tasks WHERE taskId=?').get(taskId))return;
    const recentCandidates = 20;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const rows = this.db
        .prepare(
          `SELECT h.candidateId AS id,json_extract(h.snapshot,'$.tree') AS tree,t.root FROM candidate_history h JOIN tasks t ON t.id=h.taskId
        WHERE h.taskId=? AND h.rowid NOT IN(SELECT rowid FROM candidate_history WHERE taskId=? ORDER BY revision DESC LIMIT ?)
        AND h.rowid<>(SELECT min(rowid) FROM candidate_history WHERE taskId=?)
        AND NOT EXISTS(SELECT 1 FROM delivery_intents d WHERE d.taskId=h.taskId AND d.tree=json_extract(h.snapshot,'$.tree') AND (d.status IN (?,?) OR d."commit"=t.parent))
        AND NOT EXISTS(SELECT 1 FROM direct_checkpoints c WHERE c.taskId=h.taskId AND json_extract(h.snapshot,'$.tree') IN(c.beforeTree,c.afterTree)
          AND (c.status IN (?,?) OR c.rowid=(SELECT rowid FROM direct_checkpoints WHERE taskId=h.taskId ORDER BY createdAt DESC,rowid DESC LIMIT 1)))`,
        )
        .all(
          taskId,
          taskId,
          recentCandidates,
          taskId,
          IntentStatus.PENDING,
          IntentStatus.CONFLICT,
          DirectCheckpointStatus.PENDING,
          DirectCheckpointStatus.CONFLICT,
        );
      for (const row of rows) {
        this.db
          .prepare(
            'INSERT OR IGNORE INTO candidate_reservations(root,id,tree) VALUES(?,?,?)',
          )
          .run(row.root!, row.id!, row.tree!);
        this.db
          .prepare(
            'DELETE FROM candidate_history WHERE taskId=? AND candidateId=?',
          )
          .run(taskId, row.id!);
      }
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
        WHERE t.root = c.root AND d.candidateId = c.id AND d.status IN ('pending','conflict')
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
