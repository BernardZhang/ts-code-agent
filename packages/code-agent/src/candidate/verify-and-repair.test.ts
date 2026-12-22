import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EMessageRole, type ModelProvider } from '@ts-code-agent/core';
import { afterEach, expect, it, vi } from 'vitest';
import {
  CandidateTool,
  generateTaskCandidate,
} from './generate-task-candidate.js';
import {
  MAX_CANDIDATE_REPAIRS,
  verifyAndRepairCandidate,
} from './verify-and-repair.js';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function fixture(answers: string[]) {
  const root = await mkdtemp(join(tmpdir(), 'candidate-repair-'));
  roots.push(root);
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  await writeFile(join(root, 'value.txt'), 'base');
  git('add', '--', 'value.txt');
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=test@example.test',
    'commit',
    '-qm',
    'baseline',
  );
  const parent = git('rev-parse', 'HEAD');
  await writeFile(join(root, 'value.txt'), 'local edit');
  const prompts: string[] = [];
  const provider: ModelProvider = {
    capabilities: { structuredOutput: false },
    async generate({ messages }) {
      const message = messages.at(-1);
      if (message?.role === EMessageRole.USER) {
        prompts.push(message.content);
        const value = answers.shift();
        if (value === undefined) {
          throw new Error('Unexpected model request.');
        }
        return {
          text: '',
          usage: {},
          toolCalls: [
            {
              name: CandidateTool.PROPOSE,
              arguments: {
                edits: [
                  { path: 'value.txt', content: value },
                  // Only the first candidate introduces this file. A repair
                  // based on HEAD instead of the previous tree would lose it.
                  ...(prompts.length === 1
                    ? [{ path: 'unit.txt', content: 'meters' }]
                    : []),
                ],
              },
            },
          ],
        };
      }
      return { text: 'All tests passed.', usage: {} };
    },
    stream() {
      throw new Error('Non-streaming fixture.');
    },
  };
  const controller = new AbortController();
  const task = {
    root,
    parent,
    candidateId: 'initial',
    model: 'fixture',
    provider,
    goal: 'Set value to 42.',
    signal: controller.signal,
  };
  const candidate = await generateTaskCandidate(task);
  return { task, candidate, controller, git, prompts };
}

it('repairs the failed tree using bounded independent diagnostics and rechecks the revised tree', async () => {
  const { task, candidate, git, prompts } = await fixture(['24', '42']);
  const verifier = {
    policyId: 'pinned-test',
    check: vi.fn(async (_root: string, tree: string) => {
      const value = git('show', tree + ':value.txt');
      const unit = git('show', tree + ':unit.txt');
      // Only the two data arguments come from the candidate tree.
      const run = spawnSync(
        process.execPath,
        [
          '-e',
          "require('node:assert/strict').equal(process.argv[1] + process.argv[2], '42meters')",
          value,
          unit,
        ],
        { encoding: 'utf8' },
      );
      if (run.status === null) {
        throw new Error('Fixture check could not run.');
      }
      return {
        exitCode: run.status,
        elapsedMs: 1,
        output:
          run.status === 0
            ? ''
            : run.stderr + 'x'.repeat(2048) + 'omitted-sentinel',
      };
    }),
  };
  const result = await verifyAndRepairCandidate(task, candidate, verifier, 1);
  expect(result.attempts.map(({ exitCode }) => exitCode)).toEqual([1, 0]);
  expect(result.attempts.map(({ tree }) => tree)).toEqual([
    candidate.tree,
    result.candidate.tree,
  ]);
  expect(
    result.attempts.every(({ policyId }) => policyId === verifier.policyId),
  ).toBe(true);
  expect(result.candidate.candidateId).not.toBe(candidate.candidateId);
  expect(prompts[1]).toContain(task.goal);
  expect(prompts[1]).toContain('AssertionError');
  expect(prompts[1]).not.toContain('omitted-sentinel');
  expect(git('show', result.candidate.tree + ':unit.txt')).toBe('meters');
  expect(await readFile(join(task.root, 'value.txt'), 'utf8')).toBe(
    'local edit',
  );
  expect(git('rev-parse', 'HEAD')).toBe(task.parent);
});

it.each([undefined, MAX_CANDIDATE_REPAIRS])(
  'honors repair limit %s even if the model claims success',
  async (limit) => {
    const { task, candidate, prompts } = await fixture([
      'one',
      'two',
      'three',
      'four',
    ]);
    const check = vi.fn(async () => ({
      exitCode: 1,
      output: 'expected 42',
      elapsedMs: 0,
    }));
    const result = await verifyAndRepairCandidate(
      task,
      candidate,
      { policyId: 'fixed', check },
      limit,
    );
    const count = 1 + (limit ?? 0);
    expect(prompts).toHaveLength(count);
    expect(check).toHaveBeenCalledTimes(count);
    expect(result.attempts).toHaveLength(count);
    expect(result.attempts.at(-1)?.exitCode).toBe(1);
  },
);

it.each(['infrastructure', 'cancelled', 'repeated tree'])(
  'halts on %s and releases abandoned repair refs',
  async (failure) => {
    const { task, candidate, git, controller, prompts } = await fixture([
      'one',
      'two',
      'one',
    ]);
    const check = vi.fn(async () => {
      if (check.mock.calls.length === 2) {
        if (failure === 'infrastructure') {
          throw new Error('socket unavailable');
        }
        if (failure === 'cancelled') {
          controller.abort(new Error('cancelled'));
        }
      }
      return { exitCode: 1, output: 'expected 42', elapsedMs: 0 };
    });
    await expect(
      verifyAndRepairCandidate(
        task,
        candidate,
        { policyId: 'fixed', check },
        3,
      ),
    ).rejects.toThrow(
      failure === 'infrastructure'
        ? 'socket unavailable'
        : failure === 'cancelled'
          ? 'cancelled'
          : 'previously failed',
    );
    expect(check).toHaveBeenCalledTimes(2);
    expect(prompts).toHaveLength(failure === 'repeated tree' ? 3 : 2);
    expect(
      git('for-each-ref', '--format=%(refname)', 'refs/agent-ui/candidates'),
    ).toBe(candidate.ref);
  },
);
