import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { exportCandidateTree } from '@ts-code-agent/code-agent';
import { z } from 'zod';

const verifierSchema = z.strictObject({
  image: z
    .string()
    .regex(/^(?:[a-z0-9][a-z0-9._/: -]*@)?sha256:[a-f0-9]{64}$/u)
    .refine((image) => !image.includes(' ')),
  argv: z
    .array(
      z
        .string()
        .min(1)
        .max(4096)
        .refine((value) => !value.includes('\0')),
    )
    .min(1)
    .max(32),
  socket: z.string().refine(isAbsolute),
});
type VerificationConfig = z.infer<typeof verifierSchema>;

interface CommandResult {
  stdout: Buffer;
  stderr: Buffer;
  exitCode: number;
}

function command(
  file: string,
  args: string[],
  options: {
    timeout: number;
    maxBuffer: number;
    input?: Buffer;
    signal?: AbortSignal;
  },
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      {
        encoding: 'buffer',
        maxBuffer: options.maxBuffer,
        timeout: options.timeout,
        ...(options.signal ? { signal: options.signal } : {}),
        env: {
          PATH: '/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin',
          LC_ALL: 'C',
        },
      },
      (error, stdout, stderr) => {
        if (error && (typeof error.code !== 'number' || error.killed)) {
          reject(error);
          return;
        }
        resolve({
          stdout,
          stderr,
          exitCode: typeof error?.code === 'number' ? error.code : 0,
        });
      },
    );
    child.stdin?.on('error', (error) => {
      if (!('code' in error) || error.code !== 'EPIPE') {
        reject(error);
      }
    });
    child.stdin?.end(options.input);
  });
}

export interface CheckEvidence {
  exitCode: number;
  output: string;
  elapsedMs: number;
}

const RESOURCE_LABEL = 'dev.tscodeagent.validation-attempt';
const DOCKER_ID = /^[a-f0-9]{64}$/u;
const CLEANUP_OPTIONS = { timeout: 10_000, maxBuffer: 64 * 1024 };
export const ATTACH_OUTPUT_LIMIT = 64 * 1024;

export interface BoundedAttachResult {
  exitCode: number;
  readyMarkerMatched: boolean;
  output: Buffer;
}

export function runBoundedAttach(
  file: string,
  args: string[],
  options: {
    timeout: number;
    input?: Buffer;
    signal?: AbortSignal;
    readyMarker: Buffer;
    maxOutputBytes?: number;
    env?: NodeJS.ProcessEnv;
  },
): Promise<BoundedAttachResult> {
  const maxOutputBytes = options.maxOutputBytes ?? ATTACH_OUTPUT_LIMIT;
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(
        options.signal.reason ??
          new DOMException('The operation was aborted.', 'AbortError'),
      );
      return;
    }

    const child = spawn(file, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: options.env ?? {
        PATH: '/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin',
        LC_ALL: 'C',
      },
    });

    const markerLength = options.readyMarker.length;
    const markerPrefix = Buffer.allocUnsafe(markerLength);
    let markerOffset = 0;
    let markerDecided = markerLength === 0;
    let readyMarkerMatched = markerLength === 0;

    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    const stderrChunks: Buffer[] = [];
    let stderrBytes = 0;

    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const terminate = () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        killTimer ??= setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) {
            child.kill('SIGKILL');
          }
        }, 1_000);
        killTimer.unref();
      }
    };

    const cleanup = () => {
      clearTimeout(timeoutTimer);
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = undefined;
      }
      options.signal?.removeEventListener('abort', onAbort);
    };

    const fail = (error: unknown) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(error);
    };

    const onAbort = () => {
      terminate();
      fail(
        options.signal?.reason ??
          new DOMException('The operation was aborted.', 'AbortError'),
      );
    };

    const timeoutTimer = setTimeout(() => {
      terminate();
      fail(new Error('Isolated verification timed out.'));
    }, options.timeout);
    timeoutTimer.unref();

    options.signal?.addEventListener('abort', onAbort, { once: true });

    const appendStdout = (chunk: Buffer) => {
      if (chunk.length === 0 || stdoutBytes >= maxOutputBytes) {
        return;
      }
      const remaining = maxOutputBytes - stdoutBytes;
      const slice =
        chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      stdoutChunks.push(slice);
      stdoutBytes += slice.length;
    };

    child.stdout.on('data', (chunk: Buffer) => {
      if (!markerDecided) {
        const needed = markerLength - markerOffset;
        const take = Math.min(needed, chunk.length);
        chunk.copy(markerPrefix, markerOffset, 0, take);
        markerOffset += take;
        if (markerOffset < markerLength) {
          return;
        }
        markerDecided = true;
        readyMarkerMatched = markerPrefix.equals(options.readyMarker);
        if (readyMarkerMatched && take < chunk.length) {
          appendStdout(chunk.subarray(take));
        }
        return;
      }
      if (readyMarkerMatched) {
        appendStdout(chunk);
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (chunk.length === 0 || stderrBytes >= maxOutputBytes) {
        return;
      }
      const remaining = maxOutputBytes - stderrBytes;
      const slice =
        chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      stderrChunks.push(slice);
      stderrBytes += slice.length;
    });

    child.stdin.on('error', (error) => {
      if (!('code' in error) || error.code !== 'EPIPE') {
        terminate();
        fail(error);
      }
    });
    child.stdin.end(options.input);

    child.once('error', (error) => {
      fail(error);
    });

    child.once('close', (code, termSignal) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      if (termSignal !== null || code === null) {
        reject(
          new Error(
            `Isolated verification exited unexpectedly (${termSignal ?? 'unknown'}).`,
          ),
        );
        return;
      }
      const stdoutBuffer = Buffer.concat(stdoutChunks, stdoutBytes);
      const stderrRemaining = Math.max(0, maxOutputBytes - stdoutBuffer.length);
      const stderrBuffer =
        stderrRemaining > 0
          ? Buffer.concat(stderrChunks, stderrBytes).subarray(
              0,
              stderrRemaining,
            )
          : Buffer.alloc(0);
      resolve({
        exitCode: code,
        readyMarkerMatched,
        output: Buffer.concat([stdoutBuffer, stderrBuffer]),
      });
    });
  });
}

function containerName(id: string) {
  return 'agent-ui-verify-' + z.uuid().parse(id);
}

function dockerCommand(
  socket: string,
  args: string[],
  options = CLEANUP_OPTIONS,
) {
  return command('docker', ['--host', 'unix://' + socket, ...args], options);
}

/** Verify ownership by label, then remove by immutable container ID. */
export async function recoverValidationContainer(
  socket: string,
  id: string,
): Promise<void> {
  const name = containerName(id);
  if (!isAbsolute(socket) || !(await stat(socket)).isSocket()) {
    throw new Error('Local Docker socket is unavailable for recovery.');
  }
  const listed = await dockerCommand(socket, [
    'container',
    'ls',
    '--all',
    '--no-trunc',
    '--filter',
    'name=^/' + name + '$',
    '--format',
    '{{.ID}}',
  ]);
  if (listed.exitCode !== 0) {
    throw new Error('Could not inspect verification containers.');
  }
  const container = listed.stdout.toString('ascii').trim();
  if (!container) {
    return;
  }
  if (!DOCKER_ID.test(container)) {
    throw new Error('Unexpected verification container identity.');
  }
  const ownership = await dockerCommand(socket, [
    'container',
    'inspect',
    '--format',
    '{{index .Config.Labels "' + RESOURCE_LABEL + '"}}',
    container,
  ]);
  if (
    ownership.exitCode !== 0 ||
    ownership.stdout.toString('utf8').trim() !== id
  ) {
    throw new Error('Verification container ownership does not match.');
  }
  const removed = await dockerCommand(socket, [
    'container',
    'rm',
    '--force',
    container,
  ]);
  if (removed.exitCode !== 0) {
    throw new Error('Verification container cleanup failed.');
  }
}

interface ValidationLifecycle {
  id: string;
  remember(socket: string): void;
  forget(): void;
}

export interface CandidateVerifier {
  policyId: string;
  check(
    root: string,
    tree: string,
    signal?: AbortSignal,
    lifecycle?: ValidationLifecycle,
  ): Promise<CheckEvidence>;
}

export function createCandidateVerifier(
  input: VerificationConfig,
): CandidateVerifier {
  const config = verifierSchema.parse(input);
  const policyId =
    'docker-v1-' +
    createHash('sha256')
      .update(JSON.stringify([config.image, config.argv]))
      .digest('hex')
      .slice(0, 20);
  return {
    policyId,
    async check(root, tree, signal, lifecycle) {
      signal?.throwIfAborted();
      if (!(await stat(config.socket)).isSocket()) {
        throw new Error('Local Docker socket unavailable.');
      }
      const started = performance.now();
      const stage = await mkdtemp(join(tmpdir(), 'agent-verify-'));
      const attempt = lifecycle?.id ?? randomUUID();
      const name = containerName(attempt);
      const readyMarker = Buffer.from(`agent-ready:${attempt}\n`);
      const docker = (args: string[], options: Parameters<typeof command>[2]) =>
        command(
          'docker',
          ['--host', 'unix://' + config.socket, ...args],
          options,
        );
      const setup = {
        timeout: 10_000,
        maxBuffer: 64 * 1024,
        ...(signal ? { signal } : {}),
      };
      let creationAttempted = false;
      try {
        await exportCandidateTree(root, tree, stage, signal);
        const archive = await command(
          '/usr/bin/tar',
          ['-cf', '-', '-C', stage, '.'],
          {
            ...setup,
            maxBuffer: 32 * 1024 * 1024,
          },
        );
        if (archive.exitCode !== 0) {
          throw new Error('Candidate archive failed.');
        }
        lifecycle?.remember(config.socket);
        creationAttempted = true;
        const created = await docker(
          [
            'create',
            '--interactive',
            '--name',
            name,
            '--label',
            RESOURCE_LABEL + '=' + attempt,
            '--pull=never',
            '--network=none',
            '--read-only',
            '--cap-drop=ALL',
            '--security-opt=no-new-privileges',
            '--user=65532:65532',
            '--memory=512m',
            '--memory-swap=512m',
            '--cpus=1',
            '--pids-limit=64',
            '--tmpfs',
            '/workspace:rw,nosuid,nodev,size=64m,mode=1777',
            '--tmpfs',
            '/tmp:rw,nosuid,nodev,size=32m,mode=1777',
            '--workdir=/workspace',
            '--env',
            'HOME=/tmp',
            '--entrypoint=/bin/sh',
            config.image,
            '-c',
            'mkdir source && cd source && tar -xf - && command -v "$2" >/dev/null 2>&1 && printf "%s\\n" "$1" && shift && exec "$@"',
            'agent-check',
            readyMarker.toString('utf8').trim(),
            ...config.argv,
          ],
          setup,
        );
        if (created.exitCode !== 0) {
          throw new Error('Isolated container creation failed.');
        }
        const run = await runBoundedAttach(
          'docker',
          [
            '--host',
            'unix://' + config.socket,
            'start',
            '--attach',
            '--interactive',
            name,
          ],
          {
            timeout: 60_000,
            input: archive.stdout,
            ...(signal ? { signal } : {}),
            readyMarker,
            maxOutputBytes: ATTACH_OUTPUT_LIMIT,
          },
        );
        const inspected = await docker(
          [
            'inspect',
            '--format',
            '{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}',
            name,
          ],
          setup,
        );
        const match = /^exited (\d+) (true|false)$/u.exec(
          inspected.stdout.toString('utf8').trim(),
        );
        if (inspected.exitCode !== 0 || !match || match[2] === 'true') {
          throw new Error(
            'Isolated verification ended without a valid exit result.',
          );
        }
        const exitCode = Number(match[1]);
        if (exitCode === 0 && run.exitCode !== 0) {
          throw new Error('Container attachment failed.');
        }
        if (!run.readyMarkerMatched) {
          throw new Error('Isolated verification setup failed.');
        }
        return {
          exitCode,
          elapsedMs: Math.round(performance.now() - started),
          output: run.output.toString('utf8'),
        };
      } finally {
        try {
          await rm(stage, { recursive: true, force: true });
        } finally {
          if (creationAttempted) {
            try {
              await recoverValidationContainer(config.socket, attempt);
              lifecycle?.forget();
            } catch {
              // Retain the resource record until a later successful recovery.
            }
          }
        }
      }
    },
  };
}

export function configuredCandidateVerifier(
  env = process.env,
): CandidateVerifier | undefined {
  if (!env.AGENT_UI_VERIFY_IMAGE && !env.AGENT_UI_VERIFY_ARGV) {
    return undefined;
  }
  return createCandidateVerifier({
    image: env.AGENT_UI_VERIFY_IMAGE ?? '',
    argv: JSON.parse(env.AGENT_UI_VERIFY_ARGV ?? '[]'),
    socket:
      env.AGENT_UI_DOCKER_SOCKET ?? join(homedir(), '.docker/run/docker.sock'),
  });
}
