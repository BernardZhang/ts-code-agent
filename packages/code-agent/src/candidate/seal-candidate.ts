import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requireTree, runCandidateGit, TREE_OID } from './candidate-git.js';

const MAX_EDITS = 200;
const MAX_EDIT_BYTES = 8 * 1024 * 1024;
const MAX_TREE_BYTES = 4 * 1024 * 1024;

export interface CandidateEdit {
  path: string;
  /** Null explicitly removes the path. */
  content: string | null;
  /** Expected baseline blob, or null when the path must be absent. */
  expectedBlob?: string | null | undefined;
}

export function validateCandidateEdits(edits: readonly CandidateEdit[]) {
  if (edits.length > MAX_EDITS) {
    throw new RangeError('Too many candidate edits.');
  }
  let bytes = 0;
  const paths = new Set<string>();
  for (const { path, content, expectedBlob } of edits) {
    if (
      path.includes('\\') ||
      path.includes(':') ||
      Array.from(path).some(
        (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
      ) ||
      path
        .split('/')
        .some(
          (part) =>
            !part ||
            part === '.' ||
            part === '..' ||
            part.toLowerCase() === '.git' ||
            /[ .]$/u.test(part),
        ) ||
      Buffer.byteLength(path) > 4096 ||
      paths.has(path) ||
      (typeof expectedBlob === 'string' && !TREE_OID.test(expectedBlob))
    ) {
      throw new TypeError('Invalid or duplicate candidate path.');
    }
    paths.add(path);
    bytes += content === null ? 0 : Buffer.byteLength(content);
    if (bytes > MAX_EDIT_BYTES) {
      throw new RangeError('Candidate edits exceed byte limit.');
    }
  }
}

function candidateRef(candidateId: string): string {
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/u.test(candidateId)) {
    throw new TypeError('Invalid candidate ID.');
  }
  return 'refs/agent-ui/candidates/' + candidateId;
}

/** Release a private candidate only when it still points to our exact tree. */
export async function releaseCandidate(
  root: string,
  candidateId: string,
  expectedTree: string,
) {
  if (!TREE_OID.test(expectedTree)) {
    throw new TypeError('Expected a full Git tree object ID.');
  }
  const ref = candidateRef(candidateId);
  const output = await runCandidateGit(
    root,
    ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(symref)', ref],
    { maxBuffer: 128 * 1024 },
  );
  const record = output
    .toString('utf8')
    .split('\n')
    .map((line) => line.split('\0'))
    .find(([name]) => name === ref);
  if (!record) {
    return;
  }
  if (record[1] !== expectedTree || record[2]) {
    throw new Error('Candidate reference has changed.');
  }
  await runCandidateGit(
    root,
    [
      '-c',
      'core.hooksPath=/dev/null',
      'update-ref',
      '--no-deref',
      '-d',
      ref,
      expectedTree,
    ],
    { maxBuffer: 1024 },
  );
}

/** Seal structured edits against one base tree. The Host owns repository authorization. */
export async function sealCandidate(
  root: string,
  baseTree: string,
  candidateId: string,
  edits: readonly CandidateEdit[],
  signal?: AbortSignal,
  beforeUpdate?: (tree: string) => void,
): Promise<{ tree: string; ref: string }> {
  const ref = candidateRef(candidateId);
  validateCandidateEdits(edits);
  await requireTree(root, baseTree, signal);
  const dir = await mkdtemp(join(tmpdir(), 'agent-candidate-index-'));
  const git = (args: string[], input?: string) =>
    runCandidateGit(root, args, {
      index: join(dir, 'index'),
      maxBuffer: MAX_TREE_BYTES,
      signal,
      input,
    });

  try {
    const listing = await git(['ls-tree', '-r', '-z', baseTree]);
    const modes = new Map<string, string>();
    const blobs = new Map<string, string>();
    for (const entry of new TextDecoder('utf-8', { fatal: true })
      .decode(listing)
      .split('\0')) {
      if (!entry) {
        continue;
      }
      const mode = entry.slice(0, 6);
      const path = entry.slice(entry.indexOf('\t') + 1);
      if (mode !== '100644' && mode !== '100755') {
        throw new TypeError('Base tree contains an unsupported entry mode.');
      }
      modes.set(path, mode);
      blobs.set(path, entry.slice(12, entry.indexOf('\t')));
    }

    for (const { path, expectedBlob } of edits) {
      if (
        expectedBlob !== undefined &&
        expectedBlob !== (blobs.get(path) ?? null)
      ) {
        throw new Error(`Candidate baseline conflict: ${path}`);
      }
    }

    const finalPaths = new Set(modes.keys());
    for (const { path, content } of edits) {
      if (content === null) {
        if (!finalPaths.delete(path)) {
          throw new TypeError('Cannot delete a missing candidate file.');
        }
      } else {
        finalPaths.add(path);
      }
    }
    for (const { path, content } of edits) {
      if (content === null) {
        continue;
      }
      for (
        let end = path.indexOf('/');
        end !== -1;
        end = path.indexOf('/', end + 1)
      ) {
        if (finalPaths.has(path.slice(0, end))) {
          throw new TypeError('Candidate path conflict.');
        }
      }
      if (!modes.has(path)) {
        for (const existing of finalPaths) {
          if (existing.startsWith(path + '/')) {
            throw new TypeError('Candidate path conflict.');
          }
        }
      }
    }

    await git(['read-tree', baseTree]);
    const emptyOid = '0'.repeat(baseTree.length);
    const removals: string[] = [];
    const additions: string[] = [];
    for (const { path, content } of edits) {
      if (content === null) {
        removals.push(`0 ${emptyOid}\t${path}\0`);
      } else {
        const oid = (await git(['hash-object', '-w', '--stdin'], content))
          .toString('ascii')
          .trim();
        additions.push(`${modes.get(path) ?? '100644'} ${oid}\t${path}\0`);
      }
    }

    const records = [...removals, ...additions];
    if (records.length) {
      await git(['update-index', '-z', '--index-info'], records.join(''));
    }
    const tree = (await git(['write-tree'])).toString('ascii').trim();
    if (!TREE_OID.test(tree)) {
      throw new Error('Git returned an invalid candidate tree ID.');
    }
    beforeUpdate?.(tree);
    // The successful ref update is the commit point. Once issued, wait for Git
    // instead of cancelling it and reporting a misleading definite failure.
    signal?.throwIfAborted();
    await runCandidateGit(
      root,
      ['-c', 'core.hooksPath=/dev/null', 'update-ref', ref, tree, emptyOid],
      {
        maxBuffer: 1024,
      },
    );
    return { tree, ref };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
