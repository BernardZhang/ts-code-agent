import { requireTree, runCandidateGit } from './candidate-git.js';

const DEFAULT_DIFF_BYTES = 2 * 1024 * 1024;

export interface CandidateDiffOptions {
  maxBytes?: number;
  signal?: AbortSignal;
}

/** Compare sealed objects without reading or modifying the worktree or index. */
export async function readCandidateDiff(
  root: string,
  baseTree: string,
  candidateTree: string,
  { maxBytes = DEFAULT_DIFF_BYTES, signal }: CandidateDiffOptions = {},
): Promise<string> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new RangeError('Diff byte limit must be a positive safe integer.');
  }
  for (const oid of new Set([baseTree, candidateTree])) {
    await requireTree(root, oid, signal);
  }

  const stdout = await runCandidateGit(
    root,
    [
      '-c',
      'core.quotePath=true',
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '--unified=3',
      '--inter-hunk-context=0',
      '--diff-algorithm=myers',
      '--no-indent-heuristic',
      '--no-renames',
      '--full-index',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      baseTree,
      candidateTree,
      '--',
    ],
    { maxBuffer: maxBytes, signal },
  );
  return new TextDecoder('utf-8', { fatal: true }).decode(stdout);
}
