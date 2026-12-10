import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readCandidateDiff } from './read-diff.js';

let root: string;

function git(...args: string[]) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'candidate-diff-'));
  git('init', '--quiet');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('readCandidateDiff', () => {
  it('reads immutable trees even after the checkout changes', async () => {
    const path = join(root, 'task.txt');
    writeFileSync(path, 'before\n');
    git('add', '--', 'task.txt');
    const base = git('write-tree');
    writeFileSync(path, 'candidate\n');
    git('add', '--', 'task.txt');
    const candidate = git('write-tree');
    writeFileSync(path, 'unrelated checkout edit\n');

    const diff = await readCandidateDiff(root, base, candidate);
    expect(diff).toContain('-before\n+candidate\n');
    expect(diff).not.toContain('unrelated checkout edit');
    expect(git('write-tree')).toBe(candidate);
  });

  it('rejects revision syntax and non-tree objects', async () => {
    const empty = git('write-tree');
    writeFileSync(join(root, 'task.txt'), 'content');
    const blob = git('hash-object', '-w', '--', 'task.txt');
    await expect(readCandidateDiff(root, 'HEAD', empty)).rejects.toThrow();
    await expect(readCandidateDiff(root, empty, blob)).rejects.toThrow();
  });

  it('fails before returning a partial diff after the byte cap', async () => {
    const empty = git('write-tree');
    writeFileSync(join(root, 'task.txt'), 'candidate\n'.repeat(100));
    git('add', '--', 'task.txt');
    const candidate = git('write-tree');
    await expect(
      readCandidateDiff(root, empty, candidate, { maxBytes: 100 }),
    ).rejects.toThrow();
  });
});

it('keeps full binary and unusual path changes attributable without invoking configured diff drivers', async () => {
  const empty = git('write-tree');
  const name = 'name\twith\nwhitespace.bin';
  writeFileSync(join(root, '.gitattributes'), '*.bin diff=test\n');
  writeFileSync(join(root, name), Buffer.from([0, 1, 128, 255]));
  git('config', 'diff.test.command', 'missing-agent-test-executable');
  git('add', '--', '.gitattributes', name);
  const candidate = git('write-tree');

  const diff = await readCandidateDiff(root, empty, candidate);
  expect(diff).toContain(String.raw`name\twith\nwhitespace.bin`);
  expect(diff).toContain('Binary files');
});
