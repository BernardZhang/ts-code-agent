import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { sealCandidate } from './seal-candidate.js';

let root: string;

function git(...args: string[]) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sealed-candidate-'));
  git('init', '--quiet');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

it('seals an isolated candidate without importing staged or unstaged edits', async () => {
  writeFileSync(join(root, 'existing.txt'), 'base');
  git('add', '--', 'existing.txt');
  const base = git('write-tree');
  writeFileSync(join(root, 'staged.txt'), 'user staged');
  git('add', '--', 'staged.txt');
  const userIndex = git('write-tree');
  writeFileSync(join(root, 'existing.txt'), 'user unstaged');

  const candidate = await sealCandidate(root, base, 'task-1', [
    { path: 'existing.txt', content: 'candidate' },
    { path: 'dir/added.txt', content: 'new file' },
  ]);
  expect(git('show', candidate.tree + ':existing.txt')).toBe('candidate');
  expect(git('ls-tree', '-r', '--name-only', candidate.tree)).toBe(
    'dir/added.txt\nexisting.txt',
  );
  expect(git('rev-parse', candidate.ref)).toBe(candidate.tree);
  expect(git('write-tree')).toBe(userIndex);
  expect(git('diff', '--', 'existing.txt')).toContain('+user unstaged');
  await expect(
    sealCandidate(root, base, 'task-1', [{ path: 'new', content: 'retry' }]),
  ).rejects.toThrow();
  expect(git('rev-parse', candidate.ref)).toBe(candidate.tree);
});

it.each(['../outside', '/tmp/file', '.Git/config', 'src//file', 'src\\file'])(
  'rejects unsafe candidate path %s',
  async (path) => {
    await expect(
      sealCandidate(root, git('write-tree'), 'task-2', [
        { path, content: 'x' },
      ]),
    ).rejects.toThrow();
    expect(git('for-each-ref', 'refs/agent-ui/candidates')).toBe('');
  },
);

it('rejects implicit replacement of a base file with a directory', async () => {
  writeFileSync(join(root, 'existing.txt'), 'base file');
  git('add', '--', 'existing.txt');
  const base = git('write-tree');

  await expect(
    sealCandidate(root, base, 'path-conflict', [
      { path: 'existing.txt/child.txt', content: 'new child' },
    ]),
  ).rejects.toThrow(/candidate path conflict/i);
  expect(git('for-each-ref', 'refs/agent-ui/candidates')).toBe('');
  expect(git('write-tree')).toBe(base);
});

it('rejects stale blob preconditions before publishing and supports guarded add, edit and delete', async () => {
  writeFileSync(join(root, 'edit.txt'), 'base');
  writeFileSync(join(root, 'remove.txt'), 'obsolete');
  git('add', '--', 'edit.txt', 'remove.txt');
  const base = git('write-tree');
  const original = git('rev-parse', base + ':edit.txt');
  const removed = git('rev-parse', base + ':remove.txt');

  await expect(
    sealCandidate(root, base, 'stale', [
      { path: 'edit.txt', content: 'new', expectedBlob: removed },
    ]),
  ).rejects.toThrow(/baseline conflict/);
  expect(git('for-each-ref', 'refs/agent-ui/candidates')).toBe('');

  const candidate = await sealCandidate(root, base, 'guarded', [
    { path: 'edit.txt', content: 'new', expectedBlob: original },
    { path: 'add.txt', content: 'added', expectedBlob: null },
    { path: 'remove.txt', content: null, expectedBlob: removed },
  ]);
  expect(git('diff', '--name-status', base, candidate.tree)).toBe(
    'A\tadd.txt\nM\tedit.txt\nD\tremove.txt',
  );
  expect(git('write-tree')).toBe(base);
});
