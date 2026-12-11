import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readCandidateDiffSummary } from './diff-summary.js';

it('reports changes and keeps unusual filenames as a single path', async () => {
  const root = mkdtempSync(join(tmpdir(), 'candidate-summary-'));
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  try {
    git('init', '--quiet');
    writeFileSync(join(root, 'remove.txt'), 'remove');
    writeFileSync(join(root, 'keep.txt'), 'base');
    git('add', '--', 'remove.txt', 'keep.txt');
    const base = git('write-tree');
    git('rm', '-f', '--', 'remove.txt');
    writeFileSync(join(root, 'keep.txt'), 'candidate');
    writeFileSync(join(root, 'tab\tname.txt'), 'new');
    git('add', '--', 'keep.txt', 'tab\tname.txt');
    const candidate = git('write-tree');

    const summary = await readCandidateDiffSummary(root, base, candidate);
    expect(summary.map(({ path, kind }) => [path, kind])).toEqual([
      ['keep.txt', 'modified'],
      ['remove.txt', 'deleted'],
      ['tab\tname.txt', 'added'],
    ]);
    expect(summary[0]?.before?.oid).not.toBe(summary[0]?.after?.oid);
    expect(summary[1]?.after).toBeNull();
    expect(summary[2]?.before).toBeNull();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
