import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  stat,
} from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

export const SANDBOX_EXEC_PATH = '/usr/bin/sandbox-exec';
export const LOCAL_SANDBOX_WORK_DIR = '.agent-local-sandbox';
export const SANDBOX_MAX_OUTPUT_BYTES = 64 * 1024;
export const SANDBOX_DEFAULT_TIMEOUT_MS = 60_000;

export interface LocalSandboxCapability {
  available: boolean;
  reason?: string;
}

export interface LocalSandboxRunOptions {
  projectRoot: string;
  attemptId: string;
  argv: string[];
  signal: AbortSignal;
  timeoutMs?: number;
  hostStateDir?: string;
  maxOutputBytes?: number;
}

export interface LocalSandboxRunResult {
  exitCode: number | null;
  elapsedMs: number;
  output: string;
  truncated: boolean;
  timedOut: boolean;
  cancelled: boolean;
  workspaceDrifted: boolean;
  isEnvironmentError: boolean;
  environmentReason?: string;
}

function escapeSeatbeltString(value: string): string {
  return value.replace(/\\/gu, '\\\\').replace(/"/gu, '\\"');
}

export function buildSeatbeltProfile(options: {
  scratchDir: string;
  homeDir: string;
  hostStateDir?: string;
}): string {
  const scratch = escapeSeatbeltString(options.scratchDir);
  const home = escapeSeatbeltString(options.homeDir);
  const lines = [
    '(version 1)',
    '(allow default)',
    '(deny network*)',
    '(deny file-write*)',
    `(allow file-write* (subpath "${scratch}"))`,
    '(allow file-write* (literal "/dev/null"))',
    '(allow file-write* (literal "/dev/zero"))',
    '(allow file-write* (literal "/dev/tty"))',
    `(deny file-read* (subpath "${home}/.ssh"))`,
    `(deny file-read* (subpath "${home}/.aws"))`,
    `(deny file-read* (subpath "${home}/.gnupg"))`,
    '(deny file-read* (regex #"/\\.env($|\\.)"))',
    '(deny file-read* (regex #"/\\.npmrc$"))',
  ];
  if (options.hostStateDir) {
    const state = escapeSeatbeltString(options.hostStateDir);
    lines.push(`(deny file-read* (subpath "${state}"))`);
  }
  return lines.join('\n');
}

const EXCLUDED_FINGERPRINT_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  LOCAL_SANDBOX_WORK_DIR,
]);

export async function computeWorkspaceSourceFingerprint(
  rootPath: string,
): Promise<string> {
  const hash = createHash('sha256');
  async function walk(dir: string, relPrefix: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (
        EXCLUDED_FINGERPRINT_DIRS.has(entry.name) ||
        entry.name.startsWith('.agent-direct-op-')
      ) {
        continue;
      }
      const full = join(dir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        hash.update(`D:${rel}\0`);
        await walk(full, rel);
      } else {
        try {
          const info = await stat(full);
          hash.update(`F:${rel}:${info.size}:${Math.trunc(info.mtimeMs)}\0`);
        } catch {
          hash.update(`M:${rel}\0`);
        }
      }
    }
  }
  await walk(rootPath, '');
  return hash.digest('hex');
}

function appendBoundedUtf8(
  state: { chunks: Buffer[]; totalBytes: number; truncated: boolean },
  chunk: Buffer,
  maxBytes: number,
): void {
  if (state.totalBytes >= maxBytes) {
    state.truncated = true;
    return;
  }
  const remaining = maxBytes - state.totalBytes;
  if (chunk.byteLength <= remaining) {
    state.chunks.push(chunk);
    state.totalBytes += chunk.byteLength;
    return;
  }
  state.chunks.push(chunk.subarray(0, remaining));
  state.totalBytes += remaining;
  state.truncated = true;
}

function decodeSafeUtf8(chunks: Buffer[]): string {
  const combined = Buffer.concat(chunks);
  // Strip any incomplete trailing multi-byte UTF-8 sequence caused by byte slicing
  let end = combined.byteLength;
  let back = 0;
  while (end > 0 && back < 4 && (combined[end - 1]! & 0xc0) === 0x80) {
    end -= 1;
    back += 1;
  }
  if (end > 0) {
    const lead = combined[end - 1]!;
    const expectedLen =
      (lead & 0x80) === 0
        ? 1
        : (lead & 0xe0) === 0xc0
          ? 2
          : (lead & 0xf0) === 0xe0
            ? 3
            : (lead & 0xf8) === 0xf0
              ? 4
              : 1;
    if (combined.byteLength - (end - 1) < expectedLen) {
      end -= 1;
    } else {
      end = combined.byteLength;
    }
  }
  return combined.subarray(0, end).toString('utf8');
}

function classifyEnvironmentError(
  exitCode: number | null,
  output: string,
  spawnError?: NodeJS.ErrnoException,
): { isEnvironmentError: boolean; reason?: string } {
  if (spawnError?.code === 'ENOENT') {
    return {
      isEnvironmentError: true,
      reason: `找不到可执行命令：${spawnError.message}`,
    };
  }
  if (spawnError) {
    return {
      isEnvironmentError: true,
      reason: `启动本机沙箱进程失败：${spawnError.message}`,
    };
  }
  if (exitCode === 0) {
    return { isEnvironmentError: false };
  }
  if (exitCode === 127 || /command not found/iu.test(output)) {
    return {
      isEnvironmentError: true,
      reason: '命令或工具链在当前环境中不存在。',
    };
  }
  if (/Operation not permitted|EPERM|EROFS|sandbox-exec:/iu.test(output)) {
    return {
      isEnvironmentError: true,
      reason: '命令尝试访问或写入只读工作区或受限资源，被本机沙箱拦截。',
    };
  }
  if (
    /Cannot find module|ERR_MODULE_NOT_FOUND|ModuleNotFoundError/iu.test(output)
  ) {
    return {
      isEnvironmentError: true,
      reason: '缺少项目依赖，请先在项目目录安装依赖。',
    };
  }
  return { isEnvironmentError: false };
}

function killProcessGroup(pid: number | undefined): void {
  if (!pid) {
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Process already exited.
    }
  }
}

export async function runLocalSandboxCheck(
  options: LocalSandboxRunOptions,
): Promise<LocalSandboxRunResult> {
  const realRoot = await realpath(options.projectRoot);
  const scratchBase = join(realRoot, LOCAL_SANDBOX_WORK_DIR);
  const scratchDir = join(scratchBase, options.attemptId);
  const timeoutMs = options.timeoutMs ?? SANDBOX_DEFAULT_TIMEOUT_MS;
  const maxOutputBytes = options.maxOutputBytes ?? SANDBOX_MAX_OUTPUT_BYTES;
  const preFingerprint = await computeWorkspaceSourceFingerprint(realRoot);

  await mkdir(scratchDir, { recursive: true });
  const realScratch = await realpath(scratchDir);
  const profile = buildSeatbeltProfile({
    scratchDir: realScratch,
    homeDir: homedir(),
    ...(options.hostStateDir ? { hostStateDir: options.hostStateDir } : {}),
  });

  const startedAt = Date.now();
  const bufferState = {
    chunks: [] as Buffer[],
    totalBytes: 0,
    truncated: false,
  };

  let timedOut = false;
  let cancelled = false;
  let exitCode: number | null = null;
  let spawnError: NodeJS.ErrnoException | undefined;

  try {
    await new Promise<void>((resolve) => {
      const child = spawn(
        SANDBOX_EXEC_PATH,
        ['-p', profile, '--', ...options.argv],
        {
          cwd: realRoot,
          detached: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
            HOME: realScratch,
            TMPDIR: realScratch,
            XDG_CACHE_HOME: realScratch,
            npm_config_cache: join(realScratch, 'npm-cache'),
            PYTHONDONTWRITEBYTECODE: '1',
            CI: '1',
            FORCE_COLOR: '0',
          },
        },
      );

      const onAbort = () => {
        cancelled = true;
        killProcessGroup(child.pid);
      };
      if (options.signal.aborted) {
        onAbort();
      } else {
        options.signal.addEventListener('abort', onAbort, { once: true });
      }

      const timer = setTimeout(() => {
        timedOut = true;
        killProcessGroup(child.pid);
      }, timeoutMs);

      child.stdout?.on('data', (chunk: Buffer) => {
        appendBoundedUtf8(bufferState, chunk, maxOutputBytes);
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        appendBoundedUtf8(bufferState, chunk, maxOutputBytes);
      });

      child.on('error', (err: NodeJS.ErrnoException) => {
        spawnError = err;
        clearTimeout(timer);
        options.signal.removeEventListener('abort', onAbort);
        resolve();
      });

      child.on('close', (code) => {
        exitCode = code;
        clearTimeout(timer);
        options.signal.removeEventListener('abort', onAbort);
        resolve();
      });
    });
  } finally {
    await rm(scratchDir, { recursive: true, force: true }).catch(() => {});
    try {
      const remaining = await readdir(scratchBase);
      if (remaining.length === 0) {
        await rm(scratchBase, { recursive: true, force: true }).catch(() => {});
      }
    } catch {
      // Ignore cleanup errors.
    }
  }

  const elapsedMs = Date.now() - startedAt;
  const output = decodeSafeUtf8(bufferState.chunks);
  const postFingerprint = await computeWorkspaceSourceFingerprint(realRoot);
  const workspaceDrifted = preFingerprint !== postFingerprint;
  const envCheck = classifyEnvironmentError(exitCode, output, spawnError);

  const environmentReason = timedOut
    ? `命令执行超过 ${Math.round(timeoutMs / 1000)} 秒超时限制。`
    : envCheck.reason;

  return {
    exitCode,
    elapsedMs,
    output,
    truncated: bufferState.truncated,
    timedOut,
    cancelled,
    workspaceDrifted,
    isEnvironmentError: timedOut ? false : envCheck.isEnvironmentError,
    ...(environmentReason ? { environmentReason } : {}),
  };
}

let cachedCapability: LocalSandboxCapability | null = null;

export async function probeLocalSandboxCapability(options?: {
  forceRefresh?: boolean;
}): Promise<LocalSandboxCapability> {
  if (cachedCapability && !options?.forceRefresh) {
    return cachedCapability;
  }
  if (process.platform !== 'darwin') {
    cachedCapability = {
      available: false,
      reason: '本机沙箱仅在 macOS 上支持。',
    };
    return cachedCapability;
  }
  try {
    await access(SANDBOX_EXEC_PATH);
  } catch {
    cachedCapability = {
      available: false,
      reason: '未找到 /usr/bin/sandbox-exec。',
    };
    return cachedCapability;
  }

  const probeDir = await mkdtemp(join(tmpdir(), 'agent-sandbox-probe-'));
  try {
    const realProbeDir = await realpath(probeDir);
    const signal = new AbortController().signal;
    const probeScript = [
      'const fs = require("node:fs");',
      'const net = require("node:net");',
      'const path = require("node:path");',
      // 1. Write inside scratch (HOME) must succeed
      'fs.writeFileSync(path.join(process.env.HOME, "ok.txt"), "1");',
      // 2. Write outside scratch (project root) must fail
      'let writeBlocked = false;',
      'try { fs.writeFileSync(path.join(process.cwd(), "escape.txt"), "x"); } catch { writeBlocked = true; }',
      'if (!writeBlocked) { console.error("WRITE_NOT_BLOCKED"); process.exit(2); }',
      // 3. Network socket must be blocked
      'const s = net.createConnection({ host: "127.0.0.1", port: 9 });',
      's.on("error", () => process.exit(0));',
      's.on("connect", () => { console.error("NET_NOT_BLOCKED"); process.exit(3); });',
    ].join('\n');

    const res = await runLocalSandboxCheck({
      projectRoot: realProbeDir,
      attemptId: 'self-test',
      argv: [process.execPath, '-e', probeScript],
      signal,
      timeoutMs: 10_000,
    });

    if (res.exitCode === 0 && !res.timedOut && !res.cancelled) {
      cachedCapability = { available: true };
    } else {
      cachedCapability = {
        available: false,
        reason: `macOS Seatbelt 自测未通过 (exit=${res.exitCode}): ${res.output.slice(0, 200)}`,
      };
    }
    return cachedCapability;
  } catch (err) {
    cachedCapability = {
      available: false,
      reason: `macOS Seatbelt 自测异常：${err instanceof Error ? err.message : String(err)}`,
    };
    return cachedCapability;
  } finally {
    await rm(probeDir, { recursive: true, force: true }).catch(() => {});
  }
}
