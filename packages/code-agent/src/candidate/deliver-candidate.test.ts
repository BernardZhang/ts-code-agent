import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  createDeliveryCommit,
  inspectDeliveryIntent,
  DeliveryRefStatus,
  publishDeliveryCommit,
} from './deliver-candidate.js';
import { sealCandidate } from './seal-candidate.js';

let root: string;
let base: string;
let tree: string;
const ref = 'refs/heads/agent/task-1';

function git(...args: string[]) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'agent-delivery-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.test');
  writeFileSync(join(root, 'file.txt'), 'base');
  git('add', 'file.txt');
  git('commit', '-qm', 'base');
  base = git('rev-parse', 'HEAD');
  ({ tree } = await sealCandidate(
    root,
    git('rev-parse', 'HEAD^{tree}'),
    'task-1',
    [{ path: 'file.txt', content: 'candidate' }],
  ));
  writeFileSync(join(root, 'file.txt'), 'user edits');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

it('prepares a commit without moving any branch and publishes its approved tree', async () => {
  const commit = await createDeliveryCommit(root, tree, base, 'Complete task');
  expect(git('for-each-ref', ref)).toBe('');
  expect(git('rev-parse', commit + '^{tree}')).toBe(tree);
  expect(git('rev-parse', commit + '^')).toBe(base);
  await publishDeliveryCommit(root, ref, commit, null);
  expect(git('rev-parse', ref)).toBe(commit);
  expect(git('rev-parse', 'HEAD')).toBe(base);
  expect(git('diff', '--', 'file.txt')).toContain('+user edits');
});

it('preserves a branch created or advanced since approval', async () => {
  const commit = await createDeliveryCommit(root, tree, base, 'Complete task');
  git('update-ref', ref, base);
  await expect(
    publishDeliveryCommit(root, ref, commit, null),
  ).rejects.toThrow();
  expect(git('rev-parse', ref)).toBe(base);
});

it('rejects publishing to a non-task branch and a checked-out task branch', async () => {
  const commit = await createDeliveryCommit(root, tree, base, 'Complete task');
  await expect(
    publishDeliveryCommit(root, 'refs/heads/main', commit, base),
  ).rejects.toThrow();
  git('branch', '-m', 'agent/task-1');
  await expect(publishDeliveryCommit(root, ref, commit, base)).rejects.toThrow(
    /checked out/i,
  );
  expect(git('rev-parse', 'HEAD')).toBe(base);
});

it('reconciles interrupted first delivery without moving the ref', async () => {
  const commit = await createDeliveryCommit(root, tree, base, 'Complete task');
  expect(await inspectDeliveryIntent(root, ref, commit, null)).toEqual({
    status: DeliveryRefStatus.PENDING,
    current: null,
  });
  git('update-ref', ref, base);
  expect(await inspectDeliveryIntent(root, ref, commit, null)).toEqual({
    status: DeliveryRefStatus.CONFLICT,
    current: base,
  });
  expect(await inspectDeliveryIntent(root, ref, commit, base)).toEqual({
    status: DeliveryRefStatus.PENDING,
    current: base,
  });
  await publishDeliveryCommit(root, ref, commit, base);
  expect(await inspectDeliveryIntent(root, ref, commit, base)).toEqual({
    status: DeliveryRefStatus.PUBLISHED,
    current: commit,
  });
});

it('treats a symbolic task ref as conflict even if it resolves to the expected commit', async () => {
  const commit = await createDeliveryCommit(root, tree, base, 'Complete task');
  git('symbolic-ref', ref, 'refs/heads/main');
  expect((await inspectDeliveryIntent(root, ref, commit, base)).status).toBe(
    DeliveryRefStatus.CONFLICT,
  );
  await expect(publishDeliveryCommit(root, ref, commit, base)).rejects.toThrow(
    /symbolic/i,
  );
  expect(git('symbolic-ref', ref)).toBe('refs/heads/main');
});
