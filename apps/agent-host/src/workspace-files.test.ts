import {
  mkdir,
  mkdtemp,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createTaskHost } from './task-host.js';
import { resolveWorkspace } from './workspace.js';

it('lists relative entries within the active workspace and rejects a replaced root', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'agent-workspace-files-'));
  const root = join(fixture, 'workspace');
  const outside = join(fixture, 'outside');
  const state = join(root, 'private');
  try {
    for (const path of [
      state,
      join(root, 'src'),
      join(root, 'node_modules'),
      outside,
    ]) {
      await mkdir(path, { recursive: true });
    }
    await writeFile(join(root, 'README.md'), 'document');
    await writeFile(join(root, 'src', 'index.ts'), 'source');
    await writeFile(join(outside, 'secret.txt'), 'out of scope');
    await symlink(outside, join(root, 'external'));
    let workspace = await resolveWorkspace(root);
    const host = await createTaskHost(
      join(state, 'host.db'),
      undefined,
      undefined,
      undefined,
      () => workspace,
    );
    try {
      const list = () => host.request('GET', '/api/workspace/files');
      const files = await list();
      expect(files.status).toBe(200);
      expect(JSON.parse(files.body)).toEqual({
        root: workspace.path,
        entries: [
          { path: 'src', kind: 'directory' },
          { path: 'src/index.ts', kind: 'file' },
          { path: 'README.md', kind: 'file' },
        ],
        partial: false,
      });
      workspace = await resolveWorkspace(outside);
      expect(JSON.parse((await list()).body).entries).toEqual([
        { path: 'secret.txt', kind: 'file' },
      ]);
      await rename(outside, outside + '-original');
      await symlink(root, outside);
      expect((await list()).status).toBe(422);
    } finally {
      await host.close();
    }
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});
