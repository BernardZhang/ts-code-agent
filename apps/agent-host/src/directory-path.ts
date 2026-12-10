import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  type Stats,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

export const MAX_DIRECTORY_FILES = 3000;
export const MAX_DIRECTORY_BYTES = 24 * 1024 * 1024;
export const MAX_FILE_BYTES = 4 * 1024 * 1024;
export const excludedDirectoryEntries = new Set([
  '.git',
  '.agent',
  'node_modules',
  'bower_components',
  'vendor',
]);

export interface DirectoryTarget {
  path: string;
  identity: string;
  excludedState?: string | undefined;
}

export function identity(stats: Stats): string {
  return stats.dev + ':' + stats.ino;
}

export function lstatIfPresent(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}

export function validateRoot(target: DirectoryTarget): void {
  const stats = lstatSync(target.path);
  if (
    !stats.isDirectory() ||
    identity(stats) !== target.identity ||
    realpathSync(target.path) !== target.path
  ) {
    throw new Error('Workspace directory was replaced.');
  }
}

export function workspacePathParts(relative: string): string[] {
  const parts = relative.split('/');
  for (const part of parts) {
    if (
      !part ||
      part === '.' ||
      part === '..' ||
      excludedDirectoryEntries.has(part.toLowerCase()) ||
      /[\\:]|[ .]$/u.test(part) ||
      Array.from(part).some(
        (character) =>
          character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
      )
    ) {
      throw new Error('Unsupported workspace path.');
    }
  }
  return parts;
}

export function checkedPath(target: DirectoryTarget, relative: string): string {
  validateRoot(target);
  const parts = workspacePathParts(relative);
  let path = target.path;
  let index = 0;
  for (const part of parts) {
    path = join(path, part);
    if (path === target.excludedState) {
      throw new Error('Host state is outside the workspace snapshot.');
    }
    const stats = lstatIfPresent(path);
    if (
      stats &&
      (stats.isSymbolicLink() ||
        (index < parts.length - 1 && !stats.isDirectory()))
    ) {
      throw new Error('Workspace path was replaced or is a symbolic link.');
    }
    index += 1;
  }
  return path;
}

/**
 * Pin a verified directory as the OS working directory for synchronous relative
 * filesystem operations. A replacement parent cannot redirect these operations.
 */
export function inWorkspaceParent<T>(
  target: DirectoryTarget,
  relative: string,
  operation: (name: string, checkParent: () => void) => T,
): T {
  const path = checkedPath(target, relative);
  const parent = dirname(path);
  const expected = identity(lstatSync(parent));
  const original = process.cwd();
  const checkParent = () => {
    checkedPath(target, relative);
    if (
      identity(lstatSync('.')) !== expected ||
      identity(lstatSync(parent)) !== expected ||
      realpathSync('.') !== parent
    ) {
      throw new Error('Workspace parent was replaced.');
    }
  };
  process.chdir(parent);
  try {
    checkParent();
    return operation(basename(path), checkParent);
  } finally {
    process.chdir(original);
  }
}

export interface WorkspaceFile {
  data: Buffer;
  stats: Stats;
}

export function readWorkspaceFile(
  target: DirectoryTarget,
  relative: string,
  limit = MAX_FILE_BYTES,
  truncate = false,
): WorkspaceFile | undefined {
  const path = checkedPath(target, relative);
  const expected = lstatIfPresent(path);
  if (!expected) {
    return undefined;
  }
  if (!expected.isFile()) {
    throw new Error('Expected an ordinary file.');
  }
  return inWorkspaceParent(target, relative, (name, checkParent) => {
    const fd = openSync(
      name,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stats = fstatSync(fd);
      if (
        !stats.isFile() ||
        identity(stats) !== identity(expected) ||
        identity(lstatSync(name)) !== identity(stats)
      ) {
        throw new Error('Workspace file was replaced.');
      }
      if (stats.size > limit && !truncate) {
        throw new RangeError('Workspace file exceeds the snapshot byte limit.');
      }
      const size = Math.min(stats.size, limit);
      const data = Buffer.alloc(size + Number(size === stats.size));
      let offset = 0;
      while (offset < data.length) {
        const count = readSync(fd, data, offset, data.length - offset, null);
        if (!count) {
          break;
        }
        offset += count;
      }
      const after = fstatSync(fd);
      checkParent();
      if (
        offset !== size ||
        after.mtimeMs !== stats.mtimeMs ||
        after.ctimeMs !== stats.ctimeMs ||
        identity(lstatSync(name)) !== identity(stats)
      ) {
        throw new Error('Workspace file changed while reading.');
      }
      return { data: data.subarray(0, offset), stats };
    } finally {
      closeSync(fd);
    }
  });
}
