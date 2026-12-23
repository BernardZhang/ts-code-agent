import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildSeatbeltProfile,
  probeLocalSandboxCapability,
  runLocalSandboxCheck,
} from './local-sandbox.js';

describe('M3 macOS Seatbelt LOCAL_SANDBOX', () => {
  it('generates a profile denying network, denying writes outside scratch, and denying sensitive reads', () => {
    const profile = buildSeatbeltProfile({
      scratchDir: '/work/proj/.agent-local-sandbox/att-1',
      homeDir: '/Users/alice',
      hostStateDir: '/Users/alice/.agent-host',
    });
    expect(profile).toContain('(deny network*)');
    expect(profile).toContain('(deny file-write*)');
    expect(profile).toContain(
      '(allow file-write* (subpath "/work/proj/.agent-local-sandbox/att-1"))',
    );
    expect(profile).toContain(
      '(deny file-read* (subpath "/Users/alice/.ssh"))',
    );
    expect(profile).toContain(
      '(deny file-read* (subpath "/Users/alice/.agent-host"))',
    );
  });

  it('probes real macOS sandbox-exec, blocks writes outside scratch, detects drift, and bounds 64KiB output', async () => {
    const cap = await probeLocalSandboxCapability({ forceRefresh: true });
    if (!cap.available) {
      // On non-macOS or restricted environments without nested sandbox-exec,
      // probeLocalSandboxCapability must report available=false cleanly.
      expect(cap.reason).toBeTruthy();
      return;
    }

    const dir = await mkdtemp(join(tmpdir(), 'agent-local-sbx-'));
    try {
      const realDir = await realpath(dir);
      await writeFile(join(realDir, 'app.js'), 'console.log("ok");\n', 'utf8');
      await mkdir(join(realDir, 'node_modules', 'demo-pkg'), {
        recursive: true,
      });
      await writeFile(
        join(realDir, 'node_modules', 'demo-pkg', 'index.js'),
        'module.exports = 42;\n',
        'utf8',
      );

      // 1. In-place dependency read succeeds
      const okRes = await runLocalSandboxCheck({
        projectRoot: realDir,
        attemptId: 'att-ok',
        argv: [
          process.execPath,
          '-e',
          'const v = require("demo-pkg"); console.log("VAL=" + v);',
        ],
        signal: new AbortController().signal,
      });
      expect(okRes.exitCode).toBe(0);
      expect(okRes.output).toContain('VAL=42');
      expect(okRes.workspaceDrifted).toBe(false);

      // 2. Write to project root is blocked by Seatbelt
      const writeBlockedRes = await runLocalSandboxCheck({
        projectRoot: realDir,
        attemptId: 'att-ro',
        argv: [
          process.execPath,
          '-e',
          'require("node:fs").writeFileSync("hack.txt", "no");',
        ],
        signal: new AbortController().signal,
      });
      expect(writeBlockedRes.exitCode).not.toBe(0);
      expect(writeBlockedRes.isEnvironmentError).toBe(true);

      // 3. Large output is bounded to maxOutputBytes with truncated=true
      const bigOutRes = await runLocalSandboxCheck({
        projectRoot: realDir,
        attemptId: 'att-big',
        argv: [
          process.execPath,
          '-e',
          'process.stdout.write("中".repeat(50000));',
        ],
        signal: new AbortController().signal,
        maxOutputBytes: 1024,
      });
      expect(bigOutRes.exitCode).toBe(0);
      expect(bigOutRes.truncated).toBe(true);
      expect(Buffer.byteLength(bigOutRes.output, 'utf8')).toBeLessThanOrEqual(
        1024,
      );

      // 4. External edit during run marks workspaceDrifted=true
      const driftPromise = runLocalSandboxCheck({
        projectRoot: realDir,
        attemptId: 'att-drift',
        argv: [process.execPath, '-e', 'setTimeout(() => {}, 250);'],
        signal: new AbortController().signal,
      });
      await new Promise((r) => setTimeout(r, 80));
      await writeFile(
        join(realDir, 'app.js'),
        'console.log("edited externally");\n',
        'utf8',
      );
      const driftRes = await driftPromise;
      expect(driftRes.workspaceDrifted).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
