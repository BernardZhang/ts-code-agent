import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  loadDesktopWorkspace,
  saveDesktopWorkspace,
} from './desktop-workspace.js';

it('restores an authorized Git root and accepts an explicitly selected subdirectory', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agent-desktop-workspace-'));
  try {
    const repo = join(directory, 'project');
    const state = join(directory, 'state');
    await mkdir(state);
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    execFileSync('git', [
      '-C',
      repo,
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.test',
      'commit',
      '--allow-empty',
      '-qm',
      'fixture',
    ]);
    const subdirectory = join(repo, 'src');
    await mkdir(subdirectory);
    const canonical = await realpath(repo);
    await expect(loadDesktopWorkspace(state)).resolves.toBeUndefined();
    await expect(saveDesktopWorkspace(state, repo)).resolves.toBe(canonical);
    await expect(saveDesktopWorkspace(state, subdirectory)).resolves.toBe(
      join(canonical, 'src'),
    );
    await expect(loadDesktopWorkspace(state)).resolves.toBe(
      join(canonical, 'src'),
    );
    await rm(repo, { recursive: true });
    await expect(loadDesktopWorkspace(state)).resolves.toBeUndefined();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
