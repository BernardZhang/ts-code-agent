import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { resolveRepositoryHead } from '@ts-code-agent/code-agent';

import { identity } from './directory-path.js';
import { WorkspaceMode, type Workspace } from './workspace-contract.js';

export { WorkspaceMode, type Workspace } from './workspace-contract.js';

export interface ResolvedWorkspace extends Workspace {
  identity: string;
}

export class WorkspaceAccessError extends Error {}

export async function resolveWorkspace(
  path: string,
): Promise<ResolvedWorkspace> {
  let root: string;
  let rootIdentity: string;
  try {
    root = await realpath(path);
    const stats = await stat(root);
    if (!stats.isDirectory()) {
      throw new Error('Expected a directory.');
    }
    rootIdentity = identity(stats);
    await access(root, constants.R_OK | constants.X_OK);
    if (Buffer.byteLength(JSON.stringify(root)) > 8192) {
      throw new Error('Workspace path limit exceeded.');
    }
  } catch (cause) {
    throw new WorkspaceAccessError('无法访问所选工作目录。', { cause });
  }

  const head = await resolveRepositoryHead(root).catch(() => undefined);
  return {
    path: root,
    identity: rootIdentity,
    mode: head ? WorkspaceMode.GIT : WorkspaceMode.DIRECTORY,
  };
}

export async function resolveConfiguredWorkspace(path: string | undefined) {
  if (!path) {
    return undefined;
  }
  try {
    return await resolveWorkspace(path);
  } catch (error) {
    if (error instanceof WorkspaceAccessError) {
      return error;
    }
    throw error;
  }
}
