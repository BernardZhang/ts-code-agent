import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createCandidateVerifier } from './isolated-validation.js';

const image = 'sha256:' + 'a'.repeat(64);

it('requires a fixed image, literal argv, and an absolute Unix socket path', () => {
  const config = {
    image,
    argv: ['node', 'test.js'],
    socket: '/tmp/docker.sock',
  };
  expect(() =>
    createCandidateVerifier({ ...config, image: 'node:latest' }),
  ).toThrow();
  expect(() => createCandidateVerifier({ ...config, argv: [] })).toThrow();
  expect(() =>
    createCandidateVerifier({ ...config, socket: 'docker.sock' }),
  ).toThrow();
  expect(createCandidateVerifier(config).policyId).not.toBe(
    createCandidateVerifier({ ...config, argv: ['node', 'other.js'] }).policyId,
  );
});

it('rejects an unavailable socket before recording a validation attempt', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'verifier-policy-'));
  try {
    const socket = join(directory, 'regular-file');
    await writeFile(socket, '');
    const verifier = createCandidateVerifier({ image, argv: ['node'], socket });
    const remember = vi.fn();
    await expect(
      verifier.check(directory, 'unused', undefined, {
        id: 'no-side-effects',
        remember,
        forget: vi.fn(),
      }),
    ).rejects.toThrow('Local Docker socket unavailable');
    expect(remember).not.toHaveBeenCalled();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

const realDocker = process.env.AGENT_VERIFY_TEST_DOCKER === '1';

it.runIf(realDocker)(
  'executes a candidate in the real Docker isolation policy',
  async () => {
    const socket = process.env.AGENT_VERIFY_TEST_SOCKET;
    const image = process.env.AGENT_VERIFY_TEST_IMAGE;
    if (!socket || !image) {
      throw new Error(
        'Set AGENT_VERIFY_TEST_SOCKET and AGENT_VERIFY_TEST_IMAGE',
      );
    }
    const root = await mkdtemp(join(tmpdir(), 'verifier-integration-'));
    try {
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
      git('init', '-q');
      await writeFile(join(root, 'fixture.txt'), 'sealed fixture\n');
      git('add', '--', 'fixture.txt');
      const tree = git('write-tree');
      await writeFile(join(root, 'fixture.txt'), 'uncommitted fixture\n');

      const verifier = createCandidateVerifier({
        socket,
        image,
        argv: [
          '/bin/sh',
          '-ec',
          [
            'test "$(cat fixture.txt)" = "sealed fixture"',
            'test "$(id -u)" = 65532',
            'test -d /sys/class/net/lo',
            'for device in /sys/class/net/*; do [ "${device##*/}" = lo ] || [ "$(cat "$device/operstate")" != up ]; done',
            'awk \'NR > 1 && $2 == "00000000" { found=1 } END { exit found }\' /proc/net/route',
            'test -w /tmp',
            'if touch /isolation-test 2>/dev/null; then exit 9; fi',
            'awk \'$2 == "/" && $4 ~ /(^|,)ro(,|$)/ { found=1 } END { exit !found }\' /proc/mounts',
            'test "$(cat /sys/fs/cgroup/cpu.max)" = "100000 100000"',
            'test "$(cat /sys/fs/cgroup/memory.max)" = 536870912',
            'test "$(cat /sys/fs/cgroup/memory.swap.max)" = 0',
            'test "$(cat /sys/fs/cgroup/pids.max)" = 64',
            'printf "fixture verified\\n"',
          ].join('\n'),
        ],
      });
      const remember = vi.fn();
      const forget = vi.fn();
      const report = await verifier.check(root, tree, undefined, {
        id: randomUUID(),
        remember,
        forget,
      });
      expect(report.exitCode, report.output).toBe(0);
      expect(report.output).toContain('fixture verified');
      expect(remember).toHaveBeenCalledWith(socket);
      expect(forget).toHaveBeenCalledTimes(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  90_000,
);
