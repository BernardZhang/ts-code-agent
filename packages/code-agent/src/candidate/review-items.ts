import { createHash } from 'node:crypto';

export interface ReviewItem {
  id: string;
  path: string;
  header: string | null;
  line: number;
}

export function hashReviewPatch(patch: string): string {
  return createHash('sha256').update(patch).digest('hex');
}

/** Raw Git inventory supplies file names, so quoted patch paths need no decoding. */
export function buildReviewItems(
  patch: string,
  paths: readonly string[],
): ReviewItem[] {
  const digest = hashReviewPatch(patch);
  const items: ReviewItem[] = [];
  const files: { line: number; hunks: { line: number; header: string }[] }[] =
    [];
  for (const [line, text] of patch.split('\n').entries()) {
    if (text.startsWith('diff --git ')) {
      files.push({ line, hunks: [] });
    } else if (/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/u.test(text)) {
      const file = files.at(-1);
      if (!file) {
        throw new Error('Hunk precedes patch file header.');
      }
      file.hunks.push({ line, header: text.slice(0, 512) });
    }
  }
  if (files.length !== paths.length) {
    throw new Error('Git patch file count differs from its inventory.');
  }

  for (const [index, file] of files.entries()) {
    const path = paths[index];
    if (path === undefined) {
      throw new Error('Git patch path is unavailable.');
    }
    const reviewable = file.hunks.length
      ? file.hunks
      : [{ line: file.line, header: null }];
    for (const { line, header } of reviewable) {
      items.push({ id: digest + ':' + line, path, header, line });
    }
  }
  return items;
}
