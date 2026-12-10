import { randomUUID } from 'node:crypto';
import { open, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveWorkspace } from './workspace.js';

const MAX_PATH_BYTES = 8192;

export async function loadDesktopWorkspace(
  data: string,
): Promise<string | undefined> {
  const file = await open(join(data, 'workspace.json'), 'r').catch(
    () => undefined,
  );
  if (!file) {
    return undefined;
  }
  try {
    const buffer = Buffer.alloc(MAX_PATH_BYTES + 1);
    const { bytesRead } = await file.read(buffer);
    if (bytesRead > MAX_PATH_BYTES) {
      return undefined;
    }
    const stored: unknown = JSON.parse(
      buffer.subarray(0, bytesRead).toString('utf8'),
    );
    if (typeof stored !== 'string') {
      return undefined;
    }
    const workspace = await resolveWorkspace(stored);
    return workspace.path === stored ? stored : undefined;
  } catch {
    return undefined;
  } finally {
    await file.close();
  }
}

export async function saveDesktopWorkspace(
  data: string,
  path: string,
): Promise<string> {
  const root = (await resolveWorkspace(path)).path;
  const temporary = join(data, 'workspace-' + randomUUID() + '.tmp');
  try {
    await writeFile(temporary, JSON.stringify(root), {
      mode: 0o600,
      flag: 'wx',
    });
    await rename(temporary, join(data, 'workspace.json'));
  } finally {
    await rm(temporary, { force: true });
  }
  return root;
}
