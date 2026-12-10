import { requireTree, runCandidateGit, TREE_OID } from './candidate-git.js';

const kinds = {
  A: 'added',
  D: 'deleted',
  M: 'modified',
  T: 'typeChanged',
} as const;

const RAW_HEADER = /^:([0-7]{6}) ([0-7]{6}) ([0-9a-f]+) ([0-9a-f]+) ([ADMT])$/u;

interface CandidateFileObject {
  mode: string;
  oid: string;
}

export interface CandidateFileChange {
  path: string;
  kind: (typeof kinds)[keyof typeof kinds];
  before: CandidateFileObject | null;
  after: CandidateFileObject | null;
}

function fileObject(mode: string, oid: string): CandidateFileObject | null {
  if (!TREE_OID.test(oid)) {
    throw new Error('Invalid object ID in Git diff.');
  }
  return mode === '000000' ? null : { mode, oid };
}

/** Read a bounded file inventory without parsing display-oriented patch text. */
export async function readCandidateDiffSummary(
  root: string,
  baseTree: string,
  candidateTree: string,
  signal?: AbortSignal,
): Promise<CandidateFileChange[]> {
  for (const oid of new Set([baseTree, candidateTree])) {
    await requireTree(root, oid, signal);
  }
  const output = await runCandidateGit(
    root,
    [
      'diff',
      '--raw',
      '-z',
      '--no-abbrev',
      '--no-renames',
      '--no-ext-diff',
      '--no-textconv',
      baseTree,
      candidateTree,
      '--',
    ],
    { maxBuffer: 2 * 1024 * 1024, signal },
  );
  if (output.length === 0) {
    return [];
  }
  const fields = new TextDecoder('utf-8', { fatal: true })
    .decode(output)
    .split('\0');
  if (fields.pop() !== '' || fields.length % 2 !== 0) {
    throw new Error('Invalid Git diff record boundary.');
  }

  const changes: CandidateFileChange[] = [];
  for (let index = 0; index < fields.length; index += 2) {
    const match = RAW_HEADER.exec(fields[index] ?? '');
    const path = fields[index + 1];
    const [, beforeMode, afterMode, beforeOid, afterOid, status] = match ?? [];
    if (
      !path ||
      !beforeMode ||
      !afterMode ||
      !beforeOid ||
      !afterOid ||
      (status !== 'A' && status !== 'D' && status !== 'M' && status !== 'T')
    ) {
      throw new Error('Invalid Git diff file record.');
    }
    changes.push({
      path,
      kind: kinds[status],
      before: fileObject(beforeMode, beforeOid),
      after: fileObject(afterMode, afterOid),
    });
  }
  return changes;
}
