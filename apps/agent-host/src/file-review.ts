import { realpath } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import {
  readCandidateDiffSummary,
  hashReviewPatch,
  resolveCommitTree,
} from '@ts-code-agent/code-agent';
import { readWorkspaceFile, workspacePathParts } from './directory-path.js';
import type { RegisteredTask } from './task-state.js';
import {
  ChangeKind,
  type CandidateFiles,
  type FilePreview,
} from './workspace-contract.js';
import type { ResolvedWorkspace } from './workspace.js';

const PREVIEW_LIMIT = 256 * 1024;

export async function readWorkspacePreview(
  workspace: ResolvedWorkspace,
  database: string,
  path: string,
): Promise<FilePreview> {
  const state = await realpath(dirname(database));
  const key = (value: string) => value.normalize('NFC').toLowerCase();
  const absolute = key(join(workspace.path, ...workspacePathParts(path)));
  if (absolute === key(state) || absolute.startsWith(key(state) + sep)) {
    throw new Error('Host state is private.');
  }
  const file = readWorkspaceFile(workspace, path, PREVIEW_LIMIT, true);
  if (!file) {
    throw new Error('Workspace file is missing.');
  }
  const { data, stats } = file;
  const truncated = data.length < stats.size;
  let binary = data.includes(0);
  let text = '';
  if (!binary) {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(data, {
        stream: truncated,
      });
    } catch {
      binary = true;
    }
  }
  return { path, size: stats.size, text, binary, truncated };
}

export async function summarizeCandidateFiles(
  task: RegisteredTask,
  patch: string,
  signal?: AbortSignal,
): Promise<CandidateFiles> {
  const base = await resolveCommitTree(task.root, task.parent, signal);
  const changes = await readCandidateDiffSummary(
    task.root,
    base,
    task.snapshot.tree,
    signal,
  );
  const starts: number[] = [];
  const lines = patch.split('\n');
  for (const [index, line] of lines.entries()) {
    if (line.startsWith('diff --git ')) {
      starts.push(index);
    }
  }
  if (starts.length !== changes.length) {
    throw new Error(
      'Patch file boundaries differ from the candidate inventory.',
    );
  }
  const { patchDigest, reviewDetails } = task.snapshot;
  if (patchDigest && hashReviewPatch(patch) !== patchDigest) {
    throw new Error('Review patch digest mismatch');
  }
  if (
    reviewDetails?.some(
      (item) =>
        !changes.some(
          (change, index) =>
            change.path === item.path &&
            item.line >= starts[index]! &&
            item.line < (starts[index + 1] ?? lines.length),
        ) ||
        (item.header !== null &&
          lines[item.line]?.slice(0, 512) !== item.header),
    )
  ) {
    throw new Error('Review item does not match patch');
  }
  return {
    ...(patchDigest ? { patchDigest } : {}),
    ...(reviewDetails ? { reviewDetails: [...reviewDetails] } : {}),
    candidateId: task.snapshot.candidateId,
    patch,
    files: changes.map(({ path, before, after }, index) => ({
      path,
      kind: !before
        ? ChangeKind.ADD
        : !after
          ? ChangeKind.DELETE
          : ChangeKind.MODIFY,
      start: starts[index] ?? 0,
      end: starts[index + 1] ?? lines.length,
    })),
  };
}
