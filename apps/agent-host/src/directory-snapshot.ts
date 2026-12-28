import { lstatSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { runCandidateGit } from '@ts-code-agent/code-agent';
import {
  checkedPath,
  excludedDirectoryEntries,
  identity,
  MAX_DIRECTORY_BYTES,
  MAX_DIRECTORY_FILES,
  readWorkspaceFile,
  validateRoot,
  type DirectoryTarget,
} from './directory-path.js';

export async function snapshotDirectory(
  path: string,
  state: string,
  signal: AbortSignal,
  rootIdentity = identity(lstatSync(path)),
  extraExcludedDirs: readonly string[] = [],
): Promise<{ root: string; parent: string; directory: DirectoryTarget }> {
  const statePath = await realpath(state);
  const fromState = relative(statePath, path);
  if (
    !isAbsolute(fromState) &&
    fromState !== '..' &&
    !fromState.startsWith('..' + sep)
  ) {
    throw new Error('Cannot use Host state as a workspace.');
  }
  const directory: DirectoryTarget = {
    path,
    identity: rootIdentity,
    excludedState: statePath,
  };
  validateRoot(directory);
  const storage = join(statePath, 'directory-candidates');
  await mkdir(storage, { recursive: true, mode: 0o700 });
  const root = await mkdtemp(join(storage, 'task-'));
  const git = (args:string[])=>runCandidateGit(root,args,{signal,maxBuffer:8192});
  try {
    await git(['init','--quiet','--template=']);
    const tree=await captureDirectoryTree(root,directory,extraExcludedDirs,signal);
    const parent = (
      await git([
        '-c',
        'user.name=Code Agent',
        '-c',
        'user.email=code-agent@localhost',
        'commit-tree',
        tree,
        '-m',
        'Workspace snapshot',
      ])
    )
      .toString('ascii')
      .trim();
    await git(['update-ref', 'HEAD', parent]);
    return { root, parent, directory };
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

export async function captureDirectoryTree(root:string,directory:DirectoryTarget,extraExcludedDirs:readonly string[],signal:AbortSignal) {
  validateRoot(directory);
  const indexDir=await mkdtemp(join(root,'.agent-index-'));
  const git = (args: string[], input?: string | Buffer) =>
    runCandidateGit(root, args, { maxBuffer: 8192, signal, input,index:join(indexDir,"index") });
  const extraExcludedSet = new Set(
    extraExcludedDirs.map((entry) => entry.toLowerCase()),
  );
  const index: string[] = [];
  const names = new Set<string>();
  let bytes = 0;
  let entries = 0;

  async function capture(prefix: string): Promise<void> {
    signal.throwIfAborted();
    const folder = prefix ? checkedPath(directory, prefix) : directory.path;
    const before = lstatSync(folder);
    if (!before.isDirectory()) {
      throw new Error('Workspace directory was replaced.');
    }
    const children = readdirSync(folder, { withFileTypes: true });
    if (recheckFolder(folder, directory, prefix) !== identity(before)) {
      throw new Error('Workspace directory changed during snapshot.');
    }
    for (const child of children) {
      signal.throwIfAborted();
      if (++entries > MAX_DIRECTORY_FILES) {
        throw new RangeError('Workspace snapshot entry limit exceeded.');
      }
      if (
        excludedDirectoryEntries.has(child.name.toLowerCase()) ||
        extraExcludedSet.has(child.name.toLowerCase()) ||
        child.name.startsWith('.agent-direct-op-') ||
        child.name === '.agent-local-sandbox' ||
        join(folder, child.name) === directory.excludedState ||
        child.isSymbolicLink() ||
        (!child.isFile() && !child.isDirectory())
      ) {
        continue;
      }
      const name = prefix ? prefix + '/' + child.name : child.name;
      const key = name.normalize('NFC').toLowerCase();
      if (names.has(key) || Buffer.byteLength(name) > 4096) {
        throw new Error('Ambiguous or oversized workspace path: ' + name);
      }
      names.add(key);
      if (child.isDirectory()) {
        await capture(name);
        continue;
      }
      const file = readWorkspaceFile(directory, name);
      if (!file) {
        throw new Error('Workspace file disappeared: ' + name);
      }
      bytes += file.data.length;
      if (bytes > MAX_DIRECTORY_BYTES) {
        throw new RangeError('Workspace snapshot byte limit exceeded.');
      }
      const oid = (await git(['hash-object', '-w', '--stdin'], file.data))
        .toString('ascii')
        .trim();
      const mode = file.stats.mode & 0o100 ? '100755' : '100644';
      index.push(mode + ' ' + oid + '\t' + name + '\0');
    }
    if (recheckFolder(folder, directory, prefix) !== identity(before)) {
      throw new Error('Workspace directory changed during snapshot.');
    }
  }

  try {
    await capture('');
    if (index.length) {
      await git(['update-index', '-z', '--index-info'], index.join(''));
    }
    const tree = (await git(['write-tree'])).toString('ascii').trim();
    return tree;
  } finally {
    await rm(indexDir,{recursive:true,force:true});
  }
}

function recheckFolder(
  folder: string,
  target: DirectoryTarget,
  prefix: string,
): string {
  if (prefix) {
    checkedPath(target, prefix);
  } else {
    validateRoot(target);
  }
  return identity(lstatSync(folder));
}
