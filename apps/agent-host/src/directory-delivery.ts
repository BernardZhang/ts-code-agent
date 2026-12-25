import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, sep } from 'node:path';
import { runCandidateGit } from '@ts-code-agent/code-agent';
import {
  checkedPath,
  identity,
  inWorkspaceParent,
  lstatIfPresent,
  MAX_DIRECTORY_BYTES,
  MAX_DIRECTORY_FILES,
  MAX_FILE_BYTES,
  readWorkspaceFile,
  workspacePathParts,
  type DirectoryTarget,
} from './directory-path.js';
import {
  IntentStatus,
  type DeliveryIntentStore,
  type StoredIntent,
} from './delivery-intents.js';
import type { RegisteredTask } from './task-state.js';

import { ChangeKind } from './workspace-contract.js';

interface FileChange {
  path: string;
  kind: ChangeKind;
}

export async function listDirectoryChanges(
  root: string,
  base: string,
  tree: string,
  target: DirectoryTarget,
  signal?: AbortSignal,
): Promise<FileChange[]> {
  const output = await runCandidateGit(
    root,
    [
      'diff',
      '--no-ext-diff',
      '--name-status',
      '--no-renames',
      '-z',
      base,
      tree,
    ],
    { maxBuffer: 2 * 1024 * 1024, signal },
  );
  if (!output.length) {
    return [];
  }
  const fields = new TextDecoder('utf-8', { fatal: true })
    .decode(output)
    .split('\0');
  if (
    fields.pop() !== '' ||
    fields.length % 2 ||
    fields.length / 2 > MAX_DIRECTORY_FILES
  ) {
    throw new Error('Invalid directory change manifest.');
  }
  const kinds = new Map([
    ['A', ChangeKind.ADD],
    ['M', ChangeKind.MODIFY],
    ['D', ChangeKind.DELETE],
  ]);
  const paths = new Set<string>();
  const changes: FileChange[] = [];
  for (let index = 0; index < fields.length; index += 2) {
    const kind = kinds.get(fields[index] ?? '');
    const path = fields[index + 1];
    if (!kind || !path) {
      throw new Error('Unsupported directory change.');
    }
    const absolute = join(target.path, ...workspacePathParts(path));
    const key = absolute.normalize('NFC').toLowerCase();
    if (
      paths.has(key) ||
      (target.excludedState &&
        (absolute === target.excludedState ||
          absolute.startsWith(target.excludedState + sep)))
    ) {
      throw new Error('Ambiguous or excluded directory change: ' + path);
    }
    paths.add(key);
    changes.push({ path, kind });
  }
  return changes;
}

interface BlobVersion {
  data: Buffer;
  executable: boolean;
}

async function blobVersion(
  root: string,
  tree: string,
  path: string,
  signal?: AbortSignal,
): Promise<BlobVersion> {
  const manifest = await runCandidateGit(
    root,
    ['ls-tree', '-z', tree, '--', path],
    {
      maxBuffer: 8192,
      signal,
    },
  );
  const [mode, type, oid] = manifest.toString('utf8').split(/[ \t]/u);
  if ((mode !== '100644' && mode !== '100755') || type !== 'blob' || !oid) {
    throw new Error('Unsupported candidate file: ' + path);
  }
  const data = await runCandidateGit(root, ['cat-file', 'blob', oid], {
    maxBuffer: MAX_FILE_BYTES,
    signal,
  });
  return { data, executable: mode === '100755' };
}

interface PreparedChange extends FileChange {
  before: BlobVersion | undefined;
  after: BlobVersion | undefined;
}

async function prepareChanges(
  task: RegisteredTask & { directory: DirectoryTarget },
  intent: StoredIntent,
  signal?: AbortSignal,
): Promise<PreparedChange[]> {
  const changes = await listDirectoryChanges(
    task.root,
    task.parent,
    intent.tree,
    task.directory,
    signal,
  );
  let bytes = 0;
  const prepared: PreparedChange[] = [];
  for (const change of changes) {
    const before =
      change.kind === ChangeKind.ADD
        ? undefined
        : await blobVersion(task.root, task.parent, change.path, signal);
    const after =
      change.kind === ChangeKind.DELETE
        ? undefined
        : await blobVersion(task.root, intent.tree, change.path, signal);
    bytes += (before?.data.length ?? 0) + (after?.data.length ?? 0);
    if (bytes > 2 * MAX_DIRECTORY_BYTES) {
      throw new RangeError('Directory delivery byte limit exceeded.');
    }
    prepared.push({ ...change, before, after });
  }
  return prepared;
}

function matches(
  actual: ReturnType<typeof readWorkspaceFile>,
  version: BlobVersion | undefined,
): boolean {
  if (!version || !actual) {
    return !version && !actual;
  }
  return (
    Boolean(actual.stats.mode & 0o100) === version.executable &&
    actual.data.equals(version.data)
  );
}

function applyFile(
  target: DirectoryTarget,
  change: PreparedChange,
  temporaryName: string,
): void {
  const parts = workspacePathParts(change.path);
  for (let length = 1; length < parts.length; length += 1) {
    const relative = parts.slice(0, length).join('/');
    if (!lstatIfPresent(checkedPath(target, relative))) {
      inWorkspaceParent(target, relative, (name) => mkdirSync(name));
    }
  }
  inWorkspaceParent(target, change.path, (name, checkParent) => {
    const assertUnchanged = () => {
      const current = readWorkspaceFile(target, change.path);
      checkParent();
      if (!matches(current, change.before)) {
        throw new Error('Workspace file changed.');
      }
      return current;
    };
    const current = assertUnchanged();
    if (!change.after) {
      unlinkSync(name);
      return;
    }

    const temporary = temporaryName + '-' + randomUUID();
    const fd = openSync(temporary, 'wx', 0o600);
    const temporaryIdentity = identity(fstatSync(fd));
    try {
      const baseMode = current
        ? current.stats.mode & 0o777
        : 0o644 & ~process.umask();
      const mode = change.after.executable
        ? baseMode | 0o100
        : baseMode & ~0o111;
      writeFileSync(fd, change.after.data);
      fchmodSync(fd, mode);
      fsyncSync(fd);
      assertUnchanged();
      if (identity(lstatSync(temporary)) !== temporaryIdentity) {
        throw new Error('Temporary file was replaced.');
      }
      if (change.kind === ChangeKind.ADD) {
        linkSync(temporary, name);
      } else {
        renameSync(temporary, name);
      }
    } finally {
      closeSync(fd);
      const remaining = lstatIfPresent(temporary);
      if (remaining && identity(remaining) === temporaryIdentity) {
        unlinkSync(temporary);
      }
    }
  });
}

/** Reconciliation never writes workspace files unless the caller explicitly resumes. */
export async function publishedDirectoryMatches(task: RegisteredTask & {directory:DirectoryTarget},intent:StoredIntent,signal:AbortSignal) {
 const changes=await prepareChanges(task,intent,signal);
 return changes.every(change=>matches(readWorkspaceFile(task.directory,change.path),change.after));
}

export async function deliverDirectory(
  store: DeliveryIntentStore,
  task: RegisteredTask,
  intent: StoredIntent,
  apply: boolean,
  signal?: AbortSignal,
): Promise<IntentStatus> {
  if (!task.directory || intent.status !== IntentStatus.PENDING) {
    return intent.status;
  }
  const target = task.directory;
  const changes = await prepareChanges(
    { ...task, directory: target },
    intent,
    signal,
  );
  const currentIntent = store.find(intent.taskId, intent.requestId);
  if (currentIntent?.status !== IntentStatus.PENDING) {
    return currentIntent?.status ?? IntentStatus.CONFLICT;
  }

  const pending: PreparedChange[] = [];
  let activePath = changes[0]?.path ?? '';
  try {
    for (const change of changes) {
      signal?.throwIfAborted();
      activePath = change.path;
      const progress = store.directoryFileProgress(intent, change.path);
      const actual = readWorkspaceFile(target, change.path);
      if (progress.started && matches(actual, change.after)) {
        store.recordDirectoryFile(intent, change.path, true);
      } else if (!progress.applied && matches(actual, change.before)) {
        pending.push(change);
      } else {
        throw new Error(
          'Directory content differs from the approved baseline.',
        );
      }
    }
    if (!apply && pending.length) {
      return IntentStatus.PENDING;
    }
    const temporaryName =
      '.code-agent-apply-' +
      createHash('sha256')
        .update(intent.taskId + ':' + intent.requestId)
        .digest('hex')
        .slice(0, 16);
    for (const change of pending) {
      signal?.throwIfAborted();
      activePath = change.path;
      store.recordDirectoryFile(intent, change.path, false);
      applyFile(target, change, temporaryName);
      store.recordDirectoryFile(intent, change.path, true);
    }
  } catch {
    signal?.throwIfAborted();
    store.markDirectoryConflict(intent, activePath);
    return IntentStatus.CONFLICT;
  }
  store.settle(intent.taskId, intent.requestId, IntentStatus.PUBLISHED);
  return IntentStatus.PUBLISHED;
}
