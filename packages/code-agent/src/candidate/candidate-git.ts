import { execFile } from 'node:child_process';

export const TREE_OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

interface GitOptions {
  maxBuffer: number;
  signal?: AbortSignal | undefined;
  index?: string;
  input?: string | Buffer | undefined;
}

export function runCandidateGit(
  cwd: string,
  args: string[],
  { maxBuffer, signal, index, input }: GitOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      ['--no-pager', '--no-replace-objects', ...args],
      {
        cwd,
        encoding: 'buffer',
        maxBuffer,
        signal,
        timeout: 10_000,
        env: {
          PATH: process.env.PATH,
          LC_ALL: 'C',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_OPTIONAL_LOCKS: '0',
          GIT_LITERAL_PATHSPECS: '1',
          ...(index === undefined ? {} : { GIT_INDEX_FILE: index }),
        },
      },
      (error, stdout) => {
        if (error) {
          reject(error);
        } else {
          resolve(stdout);
        }
      },
    );
    child.stdin?.on('error', reject);
    child.stdin?.end(input);
  });
}

export async function requireTree(
  root: string,
  oid: string,
  signal?: AbortSignal,
) {
  if (!TREE_OID.test(oid)) {
    throw new TypeError('Expected a full Git tree object ID.');
  }
  const type = await runCandidateGit(root, ['cat-file', '-t', oid], {
    maxBuffer: 1024,
    signal,
  });
  if (type.toString('ascii').trim() !== 'tree') {
    throw new TypeError('Expected a Git tree object.');
  }
}

export async function resolveCommitTree(
  root: string,
  commit: string,
  signal?: AbortSignal,
): Promise<string> {
  if (!TREE_OID.test(commit)) {
    throw new TypeError('Expected a full Git commit object ID.');
  }
  const output = await runCandidateGit(
    root,
    ['rev-parse', '--verify', commit + '^{commit}^{tree}'],
    { maxBuffer: 1024, signal },
  );
  const tree = output.toString('ascii').trim();
  if (!TREE_OID.test(tree)) {
    throw new Error('Git returned an invalid tree ID.');
  }
  return tree;
}

/** Resolve HEAD only when the authorized directory is itself the repository root. */
export async function resolveRepositoryHead(
  root: string,
  signal?: AbortSignal,
) {
  const top = await runCandidateGit(root, ['rev-parse', '--show-toplevel'], {
    maxBuffer: 8192,
    signal,
  });
  if (top.toString('utf8').replace(/\r?\n$/u, '') !== root) {
    throw new TypeError('Authorized workspace must be a Git root.');
  }
  const head = (
    await runCandidateGit(root, ['rev-parse', '--verify', 'HEAD^{commit}'], {
      maxBuffer: 1024,
      signal,
    })
  )
    .toString('ascii')
    .trim();
  if (!TREE_OID.test(head)) {
    throw new Error('Git returned an invalid baseline commit.');
  }
  return head;
}
