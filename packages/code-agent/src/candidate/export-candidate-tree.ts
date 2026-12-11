import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { requireTree, runCandidateGit, TREE_OID } from './candidate-git.js';

const MAX_BYTES = 24 * 1024 * 1024;
const MAX_FILES = 3000;

/** Materializes exact blobs into a newly created private directory without Git filters. */
export async function exportCandidateTree(
  root: string,
  tree: string,
  destination: string,
  signal?: AbortSignal,
): Promise<void> {
  await requireTree(root, tree, signal);
  const listing = await runCandidateGit(root, ['ls-tree', '-r', '-z', tree], {
    maxBuffer: 2 * 1024 * 1024,
    signal,
  });
  const entries = new TextDecoder('utf-8', { fatal: true })
    .decode(listing)
    .split('\0');
  if (entries.pop() !== '' && listing.length > 0) {
    throw new Error('Invalid candidate Git manifest.');
  }
  if (entries.length > MAX_FILES) {
    throw new RangeError('Candidate file limit exceeded.');
  }
  const names = new Map<string, string>();
  let bytes = 0;
  for (const entry of entries) {
    signal?.throwIfAborted();
    const split = entry.indexOf('\t');
    if (split < 0) {
      throw new Error('Invalid candidate Git entry.');
    }
    const [mode, type, oid] = entry.slice(0, split).split(' ');
    const parts = entry.slice(split + 1).split('/');
    if (
      (mode !== '100644' && mode !== '100755') ||
      type !== 'blob' ||
      !oid ||
      !TREE_OID.test(oid) ||
      parts.some(
        (part) =>
          !part ||
          part === '.' ||
          part === '..' ||
          part.toLowerCase() === '.git' ||
          /[\\:]/u.test(part) ||
          Array.from(part).some(
            (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
          ) ||
          /[ .]$/u.test(part),
      )
    ) {
      throw new TypeError('Unsupported candidate file.');
    }
    let prefix = '';
    for (const part of parts) {
      prefix += '/' + part;
      const key = prefix.normalize('NFC').toLowerCase();
      const original = names.get(key);
      if (original && original !== prefix) {
        throw new Error('Candidate contains ambiguous filesystem paths.');
      }
      names.set(key, prefix);
    }
    const data = await runCandidateGit(root, ['cat-file', 'blob', oid], {
      maxBuffer: Math.max(1, MAX_BYTES - bytes),
      signal,
    });
    bytes += data.length;
    if (bytes > MAX_BYTES) {
      throw new RangeError('Candidate byte limit exceeded.');
    }
    const path = join(destination, ...parts);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, data, {
      flag: 'wx',
      mode: mode === '100755' ? 0o755 : 0o644,
      ...(signal ? { signal } : {}),
    });
  }
}
