import { lstat, opendir, realpath } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import {
  excludedDirectoryEntries,
  identity,
  validateRoot,
} from './directory-path.js';
import {
  WorkspaceEntryKind,
  type WorkspaceEntry,
  type WorkspaceFiles,
} from './workspace-contract.js';
import type { ResolvedWorkspace } from './workspace.js';

const MAX_ENTRIES = 2000;
const MAX_PATH_BYTES = 256 * 1024;

export async function listWorkspaceFiles(
  workspace: ResolvedWorkspace,
  database: string,
  signal: AbortSignal,
): Promise<WorkspaceFiles> {
  const state = await realpath(dirname(database));
  const pathKey = (path: string) => path.normalize('NFC').toLowerCase();
  const stateKey = pathKey(state);
  const isPrivate = (path: string) => {
    const key = pathKey(path);
    return key === stateKey || key.startsWith(stateKey + sep);
  };
  if (isPrivate(workspace.path)) {
    throw new Error('Cannot browse Host state.');
  }
  const entries: WorkspaceEntry[] = [];
  let scanned = 0;
  let bytes = 0;
  let partial = false;
  let limited = false;

  async function visit(relative: string) {
    const path = join(workspace.path, relative);
    const children: WorkspaceEntry[] = [];
    try {
      const before = await lstat(path);
      if (!before.isDirectory() || (await realpath(path)) !== path) {
        throw new Error('Workspace directory has changed.');
      }
      const directory = await opendir(path);
      for await (const entry of directory) {
        signal.throwIfAborted();
        if (++scanned > MAX_ENTRIES) {
          limited = partial = true;
          break;
        }
        if (
          excludedDirectoryEntries.has(entry.name.toLowerCase()) ||
          isPrivate(join(path, entry.name)) ||
          !(entry.isDirectory() || entry.isFile())
        ) {
          continue;
        }
        const name = relative ? relative + '/' + entry.name : entry.name;
        bytes += Buffer.byteLength(name);
        if (bytes > MAX_PATH_BYTES) {
          limited = partial = true;
          break;
        }
        children.push({
          path: name,
          kind: entry.isDirectory()
            ? WorkspaceEntryKind.DIRECTORY
            : WorkspaceEntryKind.FILE,
        });
      }
      if (
        identity(await lstat(path)) !== identity(before) ||
        (await realpath(path)) !== path
      ) {
        throw new Error('Workspace directory has changed.');
      }
    } catch (error) {
      signal.throwIfAborted();
      if (!relative) {
        throw error;
      }
      partial = true;
      return;
    }

    children.sort((left, right) =>
      left.kind === right.kind
        ? left.path.localeCompare(right.path, undefined, { numeric: true })
        : left.kind === WorkspaceEntryKind.DIRECTORY
          ? -1
          : 1,
    );
    for (const child of children) {
      entries.push(child);
      if (!limited && child.kind === WorkspaceEntryKind.DIRECTORY) {
        await visit(child.path);
      }
    }
  }

  validateRoot(workspace);
  await visit('');
  validateRoot(workspace);
  return { root: workspace.path, entries, partial };
}
