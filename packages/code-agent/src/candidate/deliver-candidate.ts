import { requireTree, runCandidateGit, TREE_OID } from './candidate-git.js';

const TASK_REF = /^refs\/heads\/agent\/[a-z0-9][a-z0-9-]{0,79}$/u;

async function requireCommit(root: string, oid: string, signal?: AbortSignal) {
  if (!TREE_OID.test(oid)) {
    throw new TypeError('Expected a full Git commit object ID.');
  }
  const type = await runCandidateGit(root, ['cat-file', '-t', oid], {
    maxBuffer: 1024,
    signal,
  });
  if (type.toString('ascii').trim() !== 'commit') {
    throw new TypeError('Expected a Git commit object.');
  }
}

/** Prepare the immutable object before the Host records the delivery intent. */
export async function createDeliveryCommit(
  root: string,
  tree: string,
  parent: string,
  message: string,
  signal?: AbortSignal,
): Promise<string> {
  if (
    !message.trim() ||
    message.includes('\0') ||
    Buffer.byteLength(message) > 8192
  ) {
    throw new TypeError('Invalid delivery commit message.');
  }
  await requireTree(root, tree, signal);
  await requireCommit(root, parent, signal);
  const commit = await runCandidateGit(
    root,
    [
      '-c',
      'user.name=Code Agent',
      '-c',
      'user.email=code-agent@localhost',
      '-c',
      'commit.gpgSign=false',
      'commit-tree',
      tree,
      '-p',
      parent,
      '-F',
      '-',
    ],
    { maxBuffer: 1024, input: message, signal },
  );
  const oid = commit.toString('ascii').trim();
  if (!TREE_OID.test(oid)) {
    throw new Error('Git returned an invalid delivery commit ID.');
  }
  return oid;
}

export enum DeliveryRefStatus {
  PUBLISHED = 'published',
  PENDING = 'pending',
  CONFLICT = 'conflict',
}

function validateIntent(ref: string, commit: string, expected: string | null) {
  if (!TREE_OID.test(commit)) {
    throw new TypeError('Expected a full Git commit object ID.');
  }
  if (!TASK_REF.test(ref)) {
    throw new TypeError('Expected a local agent task branch.');
  }
  if (
    expected !== null &&
    (!TREE_OID.test(expected) || expected.length !== commit.length)
  ) {
    throw new TypeError('Invalid expected branch object ID.');
  }
}

async function isSymbolicRef(root: string, ref: string, signal?: AbortSignal) {
  try {
    await runCandidateGit(root, ['symbolic-ref', '--quiet', ref], {
      maxBuffer: 4096,
      signal,
    });
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 1) {
      return false;
    }
    throw error;
  }
}

/** Read the authoritative ref after an interrupted delivery. Never retries the write. */
export async function inspectDeliveryIntent(
  root: string,
  ref: string,
  commit: string,
  expected: string | null,
  signal?: AbortSignal,
): Promise<{ status: DeliveryRefStatus; current: string | null }> {
  validateIntent(ref, commit, expected);
  if (await isSymbolicRef(root, ref, signal)) {
    return { status: DeliveryRefStatus.CONFLICT, current: null };
  }
  const refs = await runCandidateGit(
    root,
    ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(symref)', ref],
    { maxBuffer: 1024 * 1024, signal },
  );
  const exact = refs
    .toString('utf8')
    .split('\n')
    .map((record) => record.split('\0'))
    .find(([name]) => name === ref);
  if (exact?.[2]) {
    return { status: DeliveryRefStatus.CONFLICT, current: null };
  }
  const current = exact?.[1] ?? null;
  if (current !== null && !TREE_OID.test(current)) {
    throw new Error('Git returned an invalid branch object ID.');
  }
  if (current === commit) {
    return { status: DeliveryRefStatus.PUBLISHED, current };
  }
  if (current === expected) {
    return { status: DeliveryRefStatus.PENDING, current };
  }
  return { status: DeliveryRefStatus.CONFLICT, current };
}

/** Apply only after the Host has persisted the exact expected ref and commit. */
export async function publishDeliveryCommit(
  root: string,
  ref: string,
  commit: string,
  expected: string | null,
  signal?: AbortSignal,
): Promise<void> {
  validateIntent(ref, commit, expected);
  if (await isSymbolicRef(root, ref, signal)) {
    throw new Error('Task branch is a symbolic ref.');
  }
  await requireCommit(root, commit, signal);
  const worktrees = await runCandidateGit(
    root,
    ['worktree', 'list', '--porcelain', '-z'],
    {
      maxBuffer: 1024 * 1024,
      signal,
    },
  );
  if (
    worktrees
      .toString('utf8')
      .split('\0')
      .includes('branch ' + ref)
  ) {
    throw new Error('Task branch is checked out in a worktree.');
  }

  signal?.throwIfAborted();
  await runCandidateGit(
    root,
    [
      '-c',
      'core.hooksPath=/dev/null',
      'update-ref',
      '--no-deref',
      ref,
      commit,
      expected ?? '0'.repeat(commit.length),
    ],
    { maxBuffer: 1024 },
  );
}
