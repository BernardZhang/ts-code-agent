import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { runCandidateGit } from '@ts-code-agent/code-agent';
import { listDirectoryChanges } from './directory-delivery.js';
import {
  checkedPath,
  lstatIfPresent,
  MAX_FILE_BYTES,
  readWorkspaceFile,
  validateRoot,
  workspacePathParts,
  type DirectoryTarget,
} from './directory-path.js';
import type { DirectCheckpointRecord, TaskStateStore } from './task-state.js';
import { DirectCheckpointStatus } from './ui-contract.js';
import { ChangeKind } from './workspace-contract.js';

export const DIRECT_OP_DIR_PREFIX = '.agent-direct-op-';

interface TreeBlob {
  content: Buffer;
  mode: number;
}

async function readTreeBlob(
  storeRoot: string,
  treeOrCommit: string,
  relPath: string,
  signal?: AbortSignal,
): Promise<TreeBlob | null> {
  const lsOutput = (
    await runCandidateGit(
      storeRoot,
      ['ls-tree', '-r', '-z', treeOrCommit, '--', relPath],
      { maxBuffer: 65536, signal },
    )
  ).toString('utf8');
  if (!lsOutput) {
    return null;
  }
  const entry = lsOutput.split('\0')[0] ?? '';
  const match = /^([0-7]{6}) blob ([a-f0-9]{40,64})\t/u.exec(entry);
  if (!match) {
    return null;
  }
  const gitMode = match[1];
  const oid = match[2];
  if (!oid) {
    return null;
  }
  const content = await runCandidateGit(storeRoot, ['cat-file', 'blob', oid], {
    maxBuffer: MAX_FILE_BYTES + 1024,
    signal,
  });
  return {
    content,
    mode: gitMode === '100755' ? 0o755 : 0o644,
  };
}

function writeAndFsyncTemp(tempPath: string, blob: TreeBlob): void {
  const fd = openSync(tempPath, 'wx', blob.mode);
  try {
    writeFileSync(fd, blob.content);
    fchmodSync(fd, blob.mode);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function matchesDiskBlob(
  target: DirectoryTarget,
  relPath: string,
  expected: TreeBlob | null,
): boolean {
  const abs = checkedPath(target, relPath);
  const stat = lstatIfPresent(abs);
  if (expected === null) {
    return !stat;
  }
  if (!stat || !stat.isFile()) {
    return false;
  }
  const actual = readWorkspaceFile(target, relPath);
  if (!actual) {
    return false;
  }
  return (
    actual.data.equals(expected.content) &&
    (stat.mode & 0o111) === (expected.mode & 0o111)
  );
}

function ensureParentsRecording(
  target: DirectoryTarget,
  relPath: string,
  createdDirs: string[],
): void {
  const parts = workspacePathParts(relPath).slice(0, -1);
  let currentRel = '';
  for (const part of parts) {
    currentRel = currentRel ? `${currentRel}/${part}` : part;
    const abs = checkedPath(target, currentRel);
    const stat = lstatIfPresent(abs);
    if (!stat) {
      mkdirSync(abs, { mode: 0o755 });
      if (!createdDirs.includes(currentRel)) {
        createdDirs.push(currentRel);
      }
    } else if (!stat.isDirectory()) {
      throw new Error(`Parent path is not a directory: ${currentRel}`);
    }
  }
}

function safePublishNoOverwrite(tempPath: string, absTarget: string): boolean {
  try {
    linkSync(tempPath, absTarget);
    unlinkSync(tempPath);
    return true;
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code)
        : '';
    if (code === 'EEXIST') {
      return false;
    }
    throw error;
  }
}

function cleanupBackupDir(backupDir: string | null): void {
  if (!backupDir) {
    return;
  }
  try {
    rmSync(backupDir, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup; directory is excluded from snapshots.
  }
}

function pathsOverlap(a: string, b: string): boolean {
  const normA = resolve(a);
  const normB = resolve(b);
  return (
    normA === normB ||
    normA.startsWith(normB + sep) ||
    normB.startsWith(normA + sep)
  );
}

export class RootWriteLock {
  private readonly active: { root: string; tail: Promise<void> }[] = [];

  async run<T>(root: string, fn: () => Promise<T>): Promise<T> {
    const overlapping = this.active.filter((entry) =>
      pathsOverlap(entry.root, root),
    );
    let release!: () => void;
    const gate = new Promise<void>((res) => {
      release = res;
    });
    const record = { root, tail: gate };
    this.active.push(record);
    try {
      await Promise.all(overlapping.map((entry) => entry.tail));
      return await fn();
    } finally {
      const idx = this.active.indexOf(record);
      if (idx >= 0) {
        this.active.splice(idx, 1);
      }
      release();
    }
  }
}

export interface DirectWriteResult {
  checkpointId: string;
  status: DirectCheckpointStatus;
  writtenPaths: string[];
  conflictPath: string | null;
}

export async function applyDirectWrite(options: {
  store: TaskStateStore;
  taskId: string;
  operationId: string;
  storeRoot: string;
  target: DirectoryTarget;
  beforeTree: string;
  afterTree: string;
  signal?: AbortSignal;
}): Promise<DirectWriteResult> {
  const {
    store,
    taskId,
    operationId,
    storeRoot,
    target,
    beforeTree,
    afterTree,
    signal,
  } = options;
  validateRoot(target);
  const changes = await listDirectoryChanges(
    storeRoot,
    beforeTree,
    afterTree,
    target,
    signal,
  );
  const checkpointId = `ckpt-${randomUUID()}`;
  if (changes.length === 0) {
    store.createDirectCheckpoint({
      checkpointId,
      taskId,
      operationId,
      direction: 'write',
      root: target.path,
      rootIdentity: target.identity,
      beforeTree,
      afterTree,
      backupDir: null,
      createdDirs: [],
      files: [],
    });
    store.settleDirectCheckpoint(checkpointId, DirectCheckpointStatus.APPLIED);
    return {
      checkpointId,
      status: DirectCheckpointStatus.APPLIED,
      writtenPaths: [],
      conflictPath: null,
    };
  }

  const planned: {
    path: string;
    kind: ChangeKind;
    beforeBlob: TreeBlob | null;
    afterBlob: TreeBlob | null;
    backupSlot: string;
  }[] = [];

  for (let i = 0; i < changes.length; i += 1) {
    const change = changes[i];
    if (!change) {
      continue;
    }
    const beforeBlob =
      change.kind === ChangeKind.ADD
        ? null
        : await readTreeBlob(storeRoot, beforeTree, change.path, signal);
    const afterBlob =
      change.kind === ChangeKind.DELETE
        ? null
        : await readTreeBlob(storeRoot, afterTree, change.path, signal);

    if (!matchesDiskBlob(target, change.path, beforeBlob)) {
      store.createDirectCheckpoint({
        checkpointId,
        taskId,
        operationId,
        direction: 'write',
        root: target.path,
        rootIdentity: target.identity,
        beforeTree,
        afterTree,
        backupDir: null,
        createdDirs: [],
        files: changes.map((c) => ({
          path: c.path,
          kind: c.kind,
          beforeMode: null,
          afterMode: null,
          backupSlot: null,
        })),
      });
      store.settleDirectCheckpoint(
        checkpointId,
        DirectCheckpointStatus.CONFLICT,
        change.path,
      );
      return {
        checkpointId,
        status: DirectCheckpointStatus.CONFLICT,
        writtenPaths: [],
        conflictPath: change.path,
      };
    }

    planned.push({
      path: change.path,
      kind: change.kind,
      beforeBlob,
      afterBlob,
      backupSlot: `slot-${i}`,
    });
  }

  const backupDir = mkdtempSync(join(target.path, DIRECT_OP_DIR_PREFIX));
  const createdDirs: string[] = [];

  store.createDirectCheckpoint({
    checkpointId,
    taskId,
    operationId,
    direction: 'write',
    root: target.path,
    rootIdentity: target.identity,
    beforeTree,
    afterTree,
    backupDir,
    createdDirs,
    files: planned.map((item) => ({
      path: item.path,
      kind: item.kind,
      beforeMode: item.beforeBlob?.mode ?? null,
      afterMode: item.afterBlob?.mode ?? null,
      backupSlot: item.backupSlot,
    })),
  });

  const writtenPaths: string[] = [];
  let conflictPath: string | null = null;

  for (const item of planned) {
    signal?.throwIfAborted();
    validateRoot(target);
    store.markDirectFileStarted(checkpointId, item.path);
    const absTarget = checkedPath(target, item.path);

    if (item.kind === ChangeKind.ADD && item.afterBlob) {
      ensureParentsRecording(target, item.path, createdDirs);
      store.updateDirectCheckpointCreatedDirs(checkpointId, createdDirs);
      const tempPath = join(backupDir, `tmp-${item.backupSlot}`);
      writeAndFsyncTemp(tempPath, item.afterBlob);
      if (!safePublishNoOverwrite(tempPath, absTarget)) {
        conflictPath = item.path;
        break;
      }
      store.markDirectFileApplied(checkpointId, item.path);
      writtenPaths.push(item.path);
      continue;
    }

    if (item.kind === ChangeKind.MODIFY && item.afterBlob && item.beforeBlob) {
      const slotPath = join(backupDir, item.backupSlot);
      renameSync(absTarget, slotPath);
      const movedStat = lstatIfPresent(slotPath);
      if (
        !movedStat ||
        !movedStat.isFile() ||
        !readFileSync(slotPath).equals(item.beforeBlob.content) ||
        (movedStat.mode & 0o111) !== (item.beforeBlob.mode & 0o111)
      ) {
        conflictPath = item.path;
        break;
      }
      const tempPath = join(backupDir, `tmp-${item.backupSlot}`);
      writeAndFsyncTemp(tempPath, item.afterBlob);
      if (!safePublishNoOverwrite(tempPath, absTarget)) {
        conflictPath = item.path;
        break;
      }
      store.markDirectFileApplied(checkpointId, item.path);
      writtenPaths.push(item.path);
      continue;
    }

    if (item.kind === ChangeKind.DELETE && item.beforeBlob) {
      const slotPath = join(backupDir, item.backupSlot);
      renameSync(absTarget, slotPath);
      if (
        lstatIfPresent(absTarget) ||
        !readFileSync(slotPath).equals(item.beforeBlob.content)
      ) {
        conflictPath = item.path;
        break;
      }
      store.markDirectFileApplied(checkpointId, item.path);
      writtenPaths.push(item.path);
    }
  }

  if (conflictPath) {
    store.settleDirectCheckpoint(
      checkpointId,
      DirectCheckpointStatus.CONFLICT,
      conflictPath,
    );
    return {
      checkpointId,
      status: DirectCheckpointStatus.CONFLICT,
      writtenPaths,
      conflictPath,
    };
  }

  store.settleDirectCheckpoint(checkpointId, DirectCheckpointStatus.APPLIED);
  cleanupBackupDir(backupDir);
  return {
    checkpointId,
    status: DirectCheckpointStatus.APPLIED,
    writtenPaths,
    conflictPath: null,
  };
}

export async function undoDirectCheckpoint(options: {
  store: TaskStateStore;
  checkpointId: string;
  storeRoot: string;
  target: DirectoryTarget;
  signal?: AbortSignal;
}): Promise<DirectWriteResult> {
  const { store, checkpointId, storeRoot, target, signal } = options;
  validateRoot(target);
  const checkpoint = store.getDirectCheckpoint(checkpointId);
  if (!checkpoint || checkpoint.status !== DirectCheckpointStatus.APPLIED) {
    return {
      checkpointId,
      status: DirectCheckpointStatus.CONFLICT,
      writtenPaths: [],
      conflictPath: null,
    };
  }

  const group = store.undoGroup(checkpoint);
  if (
    !group ||
    checkpoint.rootIdentity !== target.identity ||
    checkpoint.root !== target.path
  ) {
    return {
      checkpointId,
      status: DirectCheckpointStatus.CONFLICT,
      writtenPaths: [],
      conflictPath: null,
    };
  }
  const paths = new Map<
    string,
    { first: DirectCheckpointRecord; last: DirectCheckpointRecord }
  >();
  for (const record of group) {
    for (const file of record.files) {
      paths.set(file.path, {
        first: paths.get(file.path)?.first ?? record,
        last: record,
      });
    }
  }
  const planned: {
    path: string;
    kind: ChangeKind;
    beforeBlob: TreeBlob | null;
    afterBlob: TreeBlob | null;
  }[] = [];

  for (const [path, { first, last }] of paths) {
    const beforeBlob = await readTreeBlob(
      storeRoot,
      first.beforeTree,
      path,
      signal,
    );
    const afterBlob = await readTreeBlob(
      storeRoot,
      last.afterTree,
      path,
      signal,
    );
    const file = {
      path,
      kind: beforeBlob
        ? afterBlob
          ? ChangeKind.MODIFY
          : ChangeKind.DELETE
        : ChangeKind.ADD,
    };
    if (!matchesDiskBlob(target, file.path, afterBlob)) {
      store.settleDirectCheckpoint(
        checkpointId,
        DirectCheckpointStatus.CONFLICT,
        file.path,
      );
      return {
        checkpointId,
        status: DirectCheckpointStatus.CONFLICT,
        writtenPaths: [],
        conflictPath: file.path,
      };
    }

    if (!beforeBlob && !afterBlob) {
      continue;
    }
    planned.push({
      path: file.path,
      kind: file.kind,
      beforeBlob,
      afterBlob,
    });
  }

  const backupDir = mkdtempSync(join(target.path, DIRECT_OP_DIR_PREFIX));
  const reverted: string[] = [];
  let conflictPath: string | null = null;

  for (let i = planned.length - 1; i >= 0; i -= 1) {
    const item = planned[i];
    if (!item) {
      continue;
    }
    signal?.throwIfAborted();
    validateRoot(target);
    const absTarget = checkedPath(target, item.path);

    if (item.kind === ChangeKind.ADD) {
      const slotPath = join(backupDir, `undo-${i}`);
      renameSync(absTarget, slotPath);
      reverted.push(item.path);
      continue;
    }

    if (item.kind === ChangeKind.MODIFY && item.beforeBlob) {
      const slotPath = join(backupDir, `undo-${i}`);
      renameSync(absTarget, slotPath);
      const tempPath = join(backupDir, `restore-${i}`);
      writeAndFsyncTemp(tempPath, item.beforeBlob);
      if (!safePublishNoOverwrite(tempPath, absTarget)) {
        conflictPath = item.path;
        break;
      }
      reverted.push(item.path);
      continue;
    }

    if (item.kind === ChangeKind.DELETE && item.beforeBlob) {
      mkdirSync(dirname(absTarget), { recursive: true });
      const tempPath = join(backupDir, `restore-${i}`);
      writeAndFsyncTemp(tempPath, item.beforeBlob);
      if (!safePublishNoOverwrite(tempPath, absTarget)) {
        conflictPath = item.path;
        break;
      }
      reverted.push(item.path);
    }
  }

  if (conflictPath) {
    store.settleDirectCheckpoint(
      checkpointId,
      DirectCheckpointStatus.CONFLICT,
      conflictPath,
    );
    return {
      checkpointId,
      status: DirectCheckpointStatus.CONFLICT,
      writtenPaths: reverted,
      conflictPath,
    };
  }

  const dirsReversed = group.flatMap((record) => record.createdDirs).reverse();
  for (const relDir of dirsReversed) {
    try {
      const absDir = checkedPath(target, relDir);
      const entries = readdirSync(absDir);
      if (entries.length === 0) {
        rmdirSync(absDir);
      }
    } catch {
      // Leave non-empty or concurrently changed directories intact.
    }
  }

  store.settleUndoGroup(group);
  cleanupBackupDir(backupDir);
  return {
    checkpointId,
    status: DirectCheckpointStatus.UNDONE,
    writtenPaths: reverted,
    conflictPath: null,
  };
}

export async function reconcilePendingDirectCheckpoints(
  store: TaskStateStore,
): Promise<void> {
  const pending: DirectCheckpointRecord[] =
    store.listPendingDirectCheckpoints();
  for (const ckpt of pending) {
    const task = store.read(ckpt.taskId);
    const target = task.directory;
    let allApplied = Boolean(
      target &&
        target.identity === ckpt.rootIdentity &&
        target.path === ckpt.root &&
        ckpt.files.length > 0,
    );
    if (target && allApplied) {
      try {
        validateRoot(target);
        for (const file of ckpt.files) {
          const expected = await readTreeBlob(
            task.root,
            ckpt.afterTree,
            file.path,
          );
          if (!file.started || !matchesDiskBlob(target, file.path, expected)) {
            allApplied = false;
            break;
          }
          if (!file.applied) {
            store.markDirectFileApplied(ckpt.checkpointId, file.path);
          }
        }
      } catch {
        allApplied = false;
      }
    }
    if (allApplied) {
      store.settleDirectCheckpoint(
        ckpt.checkpointId,
        DirectCheckpointStatus.APPLIED,
      );
      cleanupBackupDir(ckpt.backupDir);
    } else {
      store.settleDirectCheckpoint(
        ckpt.checkpointId,
        DirectCheckpointStatus.CONFLICT,
        ckpt.files.find((file) => !file.applied)?.path ?? null,
      );
    }
  }
}
