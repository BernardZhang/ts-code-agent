import { DatabaseSync } from 'node:sqlite';

const deliverySchema = `
        CREATE TABLE IF NOT EXISTS delivery_intents (
          taskId TEXT NOT NULL,
          requestId TEXT NOT NULL,
          revision INTEGER NOT NULL,
          candidateId TEXT NOT NULL,
          tree TEXT NOT NULL,
          policyId TEXT NOT NULL,
          attemptId TEXT NOT NULL,
          ref TEXT NOT NULL,
          expected TEXT,
          "commit" TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN (
            'pending', 'published', 'conflict', 'withdrawn'
          )),
          PRIMARY KEY (taskId, requestId)
        ) STRICT;
        CREATE UNIQUE INDEX IF NOT EXISTS delivery_intents_one_pending
          ON delivery_intents (taskId) WHERE status = 'pending';
`;

function requiresDeliveryMigration(db: DatabaseSync): boolean {
  const table = db
    .prepare(
      "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'delivery_intents'",
    )
    .get();
  return typeof table?.sql === 'string' && !table.sql.includes("'withdrawn'");
}

function migrateDeliveryIntents(db: DatabaseSync): void {
  if (!requiresDeliveryMigration(db)) {
    return;
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    if (requiresDeliveryMigration(db)) {
      db.exec(`
        DROP INDEX IF EXISTS delivery_intents_one_pending;
        ALTER TABLE delivery_intents RENAME TO legacy_delivery_intents;
        ${deliverySchema}
        INSERT INTO delivery_intents (
          taskId, requestId, revision, candidateId, tree, policyId, attemptId, ref, expected, "commit", status
        ) SELECT taskId, requestId, revision, candidateId, tree, policyId, attemptId, ref, expected, "commit", status
          FROM legacy_delivery_intents ORDER BY rowid;
        DROP TABLE legacy_delivery_intents;
      `);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function openHostState(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  try {
    db.exec(`
        PRAGMA busy_timeout = 5000;
        PRAGMA synchronous = FULL;
        CREATE TABLE IF NOT EXISTS host_owner (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          token TEXT NOT NULL,
          pid INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS activity_active (
          id TEXT PRIMARY KEY,
          label TEXT NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS activity_events (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          id TEXT NOT NULL,
          label TEXT NOT NULL,
          status TEXT NOT NULL,
          at INTEGER NOT NULL
        ) STRICT;
        CREATE TRIGGER IF NOT EXISTS prune_activity_events
          AFTER INSERT ON activity_events
        BEGIN
          DELETE FROM activity_events WHERE seq <= NEW.seq - 150;
        END;
        CREATE TABLE IF NOT EXISTS candidate_reservations (
          root TEXT NOT NULL,
          id TEXT NOT NULL,
          tree TEXT NOT NULL,
          PRIMARY KEY (root, id)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS validation_resources (
          id TEXT PRIMARY KEY,
          socket TEXT NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS tasks (
          id TEXT PRIMARY KEY,
          root TEXT NOT NULL,
          parent TEXT NOT NULL,
          expected TEXT,
          revision INTEGER NOT NULL,
          snapshot TEXT NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS projects (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          path TEXT NOT NULL,
          mode TEXT NOT NULL,
          identity TEXT NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS task_projects (
          taskId TEXT PRIMARY KEY REFERENCES tasks (id) ON DELETE CASCADE,
          projectId TEXT NOT NULL REFERENCES projects (id)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS directory_delivery_files (
          taskId TEXT NOT NULL,
          requestId TEXT NOT NULL,
          path TEXT NOT NULL,
          started INTEGER NOT NULL,
          applied INTEGER NOT NULL,
          PRIMARY KEY (taskId, requestId, path)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS directory_delivery_conflicts (
          taskId TEXT NOT NULL,
          requestId TEXT NOT NULL,
          path TEXT NOT NULL,
          PRIMARY KEY (taskId, requestId)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS task_inputs (
          taskId TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
          revision INTEGER NOT NULL CHECK (revision >= 0),
          candidateId TEXT NOT NULL,
          text TEXT NOT NULL,
          PRIMARY KEY (taskId, revision)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS candidate_history (
          taskId TEXT NOT NULL,
          candidateId TEXT NOT NULL,
          revision INTEGER NOT NULL,
          snapshot TEXT NOT NULL,
          PRIMARY KEY (taskId, candidateId)
        ) STRICT;
        CREATE TRIGGER IF NOT EXISTS archive_candidate_on_replace
          AFTER UPDATE OF snapshot ON tasks
          WHEN json_extract(OLD.snapshot, '$.candidateId') <> json_extract(NEW.snapshot, '$.candidateId')
        BEGIN
          INSERT INTO candidate_history (taskId, candidateId, revision, snapshot)
          VALUES (OLD.id, json_extract(OLD.snapshot, '$.candidateId'), OLD.revision, OLD.snapshot);
        END;
${deliverySchema}
        CREATE TABLE IF NOT EXISTS project_execution_configs (
          projectId TEXT PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
          executionMode TEXT NOT NULL CHECK (executionMode IN ('isolated_review', 'direct')),
          configRevision INTEGER NOT NULL CHECK (configRevision >= 0),
          maxRepairs INTEGER NOT NULL CHECK (maxRepairs >= 0 AND maxRepairs <= 3),
          presetJson TEXT,
          grantJson TEXT
        ) STRICT;
        CREATE TABLE IF NOT EXISTS task_execution_modes (
          taskId TEXT PRIMARY KEY REFERENCES tasks (id) ON DELETE CASCADE,
          executionMode TEXT NOT NULL CHECK (executionMode IN ('isolated_review', 'direct')),
          projectConfigRevision INTEGER NOT NULL CHECK (projectConfigRevision >= 0),
          workspaceIdentity TEXT NOT NULL,
          runRequestId TEXT
        ) STRICT;
        CREATE TABLE IF NOT EXISTS direct_run_requests (
          runRequestId TEXT PRIMARY KEY,
          taskId TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
          revision INTEGER NOT NULL CHECK (revision >= 0)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS direct_checkpoints (
          checkpointId TEXT PRIMARY KEY,
          taskId TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
          operationId TEXT NOT NULL,
          direction TEXT NOT NULL CHECK (direction IN ('write', 'undo')),
          root TEXT NOT NULL,
          rootIdentity TEXT NOT NULL,
          beforeTree TEXT NOT NULL,
          afterTree TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('pending', 'applied', 'conflict', 'undone')),
          conflictPath TEXT,
          backupDir TEXT,
          createdDirsJson TEXT NOT NULL,
          createdAt INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS direct_checkpoint_files (
          checkpointId TEXT NOT NULL REFERENCES direct_checkpoints (checkpointId) ON DELETE CASCADE,
          path TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('add', 'modify', 'delete')),
          beforeMode INTEGER,
          afterMode INTEGER,
          backupSlot TEXT,
          started INTEGER NOT NULL,
          applied INTEGER NOT NULL,
          PRIMARY KEY (checkpointId, path)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS validation_attempts (
          taskId TEXT NOT NULL REFERENCES tasks(id), attemptId TEXT NOT NULL,
          reportJson TEXT NOT NULL CHECK(json_valid(reportJson)), PRIMARY KEY(taskId,attemptId)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS direct_validation_reports (
          taskId TEXT PRIMARY KEY REFERENCES tasks (id) ON DELETE CASCADE,
          checkpointId TEXT NOT NULL,
          channel TEXT NOT NULL CHECK (channel IN ('static', 'local_sandbox', 'docker')),
          status TEXT NOT NULL CHECK (status IN ('idle', 'awaiting_authorization', 'running', 'passed', 'failed', 'environment_error', 'stale')),
          summary TEXT NOT NULL,
          exitCode INTEGER,
          elapsedMs INTEGER,
          output TEXT NOT NULL,
          truncated INTEGER NOT NULL,
          remainingRepairs INTEGER NOT NULL,
          entryPath TEXT,
          challengeJson TEXT,
          updatedAt INTEGER NOT NULL
        ) STRICT;
      `);
    migrateDeliveryIntents(db);
    db.exec('BEGIN IMMEDIATE');
    try {
      if (
        !db
          .prepare('PRAGMA table_info(tasks)')
          .all()
          .some(({ name }) => name === 'directory')
      ) {
        db.exec('ALTER TABLE tasks ADD COLUMN directory TEXT');
      }
      if (
        !db
          .prepare('PRAGMA table_info(task_inputs)')
          .all()
          .some(({ name }) => name === 'inputTokens')
      ) {
        db.exec('ALTER TABLE task_inputs ADD COLUMN inputTokens TEXT');
      }
      if (
        !db
          .prepare('PRAGMA table_info(candidate_history)')
          .all()
          .some(({ name }) => name === 'parent')
      ) {
        db.exec(`ALTER TABLE candidate_history ADD COLUMN parent TEXT;
          DROP TRIGGER archive_candidate_on_replace;
          CREATE TRIGGER archive_candidate_on_replace AFTER UPDATE OF snapshot ON tasks
          WHEN json_extract(OLD.snapshot,'$.candidateId') <> json_extract(NEW.snapshot,'$.candidateId')
          BEGIN
            INSERT INTO candidate_history(taskId,candidateId,revision,snapshot,parent)
            VALUES(OLD.id,json_extract(OLD.snapshot,'$.candidateId'),OLD.revision,OLD.snapshot,OLD.parent);
          END;`);
      }
      db.exec(`CREATE TABLE IF NOT EXISTS draft_turns(seq INTEGER PRIMARY KEY,draft TEXT NOT NULL, scope TEXT NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS run_results(id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, status INTEGER NOT NULL, body TEXT NOT NULL) STRICT;`);
      if (
        !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='task_turns'").get()
      ) {
        db.exec(`CREATE TABLE task_turns(seq INTEGER PRIMARY KEY, taskId TEXT NOT NULL REFERENCES tasks(id), data TEXT NOT NULL) STRICT;
          CREATE INDEX turns_by_task ON task_turns(taskId,seq);
          INSERT INTO task_turns(taskId,data)
          SELECT taskId,json_object('kind',CASE WHEN revision=0 THEN 'user_goal' WHEN text LIKE '自动修复尝试 #%上一版验证失败。%' THEN 'auto_repair' ELSE 'user_revision' END,
            'text',text,'revision',revision,'reply','','candidateId',candidateId,'inputTokens',json(coalesce(inputTokens,'[]')),
            'turnChanges',json('[]'),'createdAt',0) FROM task_inputs ORDER BY taskId,revision;`);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}
