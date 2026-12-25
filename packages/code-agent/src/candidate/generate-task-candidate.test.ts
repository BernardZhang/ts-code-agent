import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ToolErrorCode, type ModelProvider } from '@ts-code-agent/core';
import { expect, it } from 'vitest';
import {
  generateTaskCandidate,
  CandidateTool,
  CandidateFailureReason,
} from './generate-task-candidate.js';

it.each([
  'baseline',
  'multi-file',
  'unapproved-tool',
  'rooted-list',
  'duplicate-proposal',
  'read-only',
  'step-limit',
  'proposal-at-step-limit',
  'output-limit',
])(
  '%s preserves the checkout and returns the expected result',
  async (scenario) => {
    const root = mkdtempSync(join(tmpdir(), 'agent-task-candidate-'));
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
    try {
      git('init', '-q', '-b', 'main');
      writeFileSync(join(root, 'main.ts'), 'export const limit = 10;\n');
      writeFileSync(join(root, 'limit.test.ts'), 'expect(limit).toBe(10);\n');
      git('add', 'main.ts', 'limit.test.ts');
      git(
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.test',
        'commit',
        '-qm',
        'base',
      );
      const parent = git('rev-parse', 'HEAD');
      writeFileSync(join(root, 'main.ts'), 'uncommitted checkout content\n');
      const proposedEdit = {
        path: 'main.ts',
        content: 'export const limit = 20;\n',
      };
      let step = 0;
      const provider: ModelProvider = {
        capabilities: { structuredOutput: false },
        async generate({ messages }) {
          step++;
          if (scenario === 'unapproved-tool' && step <= 2) {
            if (step === 2) {
              expect(messages.at(-1)?.content).toContain(
                ToolErrorCode.PERMISSION_DENIED,
              );
            }
            return {
              text: '',
              usage: {},
              toolCalls: [
                step === 1
                  ? { name: 'unapproved_fixture_tool', arguments: {} }
                  : {
                      name: CandidateTool.PROPOSE,
                      arguments: { edits: [proposedEdit] },
                    },
              ],
            };
          }
          if (scenario === 'multi-file' && step <= 2) {
            if (step === 2) {
              expect(messages.at(-1)?.content).toContain(
                'expect(limit).toBe(10)',
              );
              expect(messages.at(-1)?.content).toContain('limit = 10');
            }
            return {
              text: '',
              usage: {},
              toolCalls: [
                {
                  name:
                    step === 1
                      ? CandidateTool.READ_BATCH
                      : CandidateTool.PROPOSE,
                  arguments:
                    step === 1
                      ? { paths: ['main.ts', 'limit.test.ts'] }
                      : {
                          edits: [
                            proposedEdit,
                            {
                              path: 'limit.test.ts',
                              content: 'expect(limit).toBe(20);\n',
                            },
                          ],
                        },
                },
              ],
            };
          }
          if (scenario === 'proposal-at-step-limit') {
            return {
              text: '',
              usage: {},
              toolCalls: [
                step === 10
                  ? {
                      name: CandidateTool.PROPOSE,
                      arguments: { edits: [proposedEdit] },
                    }
                  : { name: CandidateTool.LIST, arguments: {} },
              ],
            };
          }
          if (scenario === 'step-limit') {
            return {
              text: '',
              usage: {},
              toolCalls: [{ name: CandidateTool.LIST, arguments: {} }],
            };
          }
          if (scenario === 'output-limit') {
            return { text: 'unfinished', usage: {}, finishReason: 'length' };
          }
          if (scenario === 'read-only') {
            if (step === 1) {
              return {
                text: '',
                usage: {},
                toolCalls: [
                  { name: CandidateTool.READ, arguments: { path: 'main.ts' } },
                ],
              };
            }
            return {
              text: step === 2 ? 'The limit is 10.' : 'No file edit is needed.',
              usage: {},
            };
          }
          if (scenario === 'rooted-list' && step <= 2) {
            if (step === 2) {
              expect(messages.at(-1)?.content).toContain('main.ts');
            }
            return {
              text: '',
              usage: {},
              toolCalls: [
                {
                  name: step === 1 ? CandidateTool.LIST : CandidateTool.PROPOSE,
                  arguments:
                    step === 1 ? { prefix: '/' } : { edits: [proposedEdit] },
                },
              ],
            };
          }
          if (scenario === 'duplicate-proposal' && step <= 2) {
            if (step === 2) {
              expect(messages.at(-1)?.content).toContain(
                'Invalid or duplicate candidate path.',
              );
            }
            return {
              text: '',
              usage: {},
              toolCalls: [
                {
                  name: CandidateTool.PROPOSE,
                  arguments: {
                    edits:
                      step === 1
                        ? [
                            proposedEdit,
                            { path: proposedEdit.path, content: null },
                          ]
                        : [proposedEdit],
                  },
                },
              ],
            };
          }
          if (scenario !== 'baseline') {
            return { text: '候选已准备', usage: {} };
          }
          if (step === 1) {
            return { text: 'I would update the limit.', usage: {} };
          }
          if (step === 2) {
            expect(messages.at(-1)?.content).toContain(CandidateTool.PROPOSE);
            return {
              text: '',
              usage: {},
              toolCalls: [
                { name: CandidateTool.READ, arguments: { path: 'main.ts' } },
              ],
            };
          }
          if (step === 3) {
            const evidence = messages.at(-1)?.content ?? '';
            expect(evidence).toContain('limit = 10');
            expect(evidence).not.toContain('uncommitted');
            return {
              text: '',
              usage: {},
              toolCalls: [
                {
                  name: CandidateTool.PROPOSE,
                  arguments: {
                    edits: [
                      {
                        path: 'main.ts',
                        content: 'export const limit = 20;\n',
                      },
                    ],
                  },
                },
              ],
            };
          }
          return { text: '候选已准备', usage: {} };
        },
        stream() {
          throw new Error('Non-streaming fixture');
        },
      };
      const result = generateTaskCandidate({
        root,
        parent,
        candidateId: 'task-1',
        goal: 'Set limit to 20',
        provider,
        model: 'fixture',
      });
      if (scenario === 'step-limit' || scenario === 'output-limit') {
        await expect(result).rejects.toMatchObject(
          scenario === 'step-limit'
            ? { reason: CandidateFailureReason.STEP_LIMIT, limit: 10 }
            : { reason: CandidateFailureReason.OUTPUT_LIMIT },
        );
        expect(step).toBe(scenario === 'step-limit' ? 10 : 1);
        return;
      }
      if (scenario === 'read-only') {
        await expect(result).rejects.toMatchObject({
          name: 'CandidateProposalMissing',
          reply: 'The limit is 10.',
        });
        expect(git('for-each-ref', 'refs/agent-ui/candidates')).toBe('');
        return;
      }
      const candidate = await result;
      expect(candidate.files).toEqual(
        scenario === 'multi-file' ? ['limit.test.ts', 'main.ts'] : ['main.ts'],
      );
      if (scenario === 'multi-file') {
        expect(git('show', candidate.tree + ':limit.test.ts')).toContain(
          'expect(limit).toBe(20)',
        );
      }
      expect(git('show', candidate.tree + ':main.ts')).toContain('limit = 20');
      expect(git('diff', '--', 'main.ts')).toContain(
        '+uncommitted checkout content',
      );
      expect(git('rev-parse', 'HEAD')).toBe(parent);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it('searches and patches a large executable baseline without reading the checkout', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-large-candidate-'));
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  try {
    git('init', '-q');
    const path = 'file090.ts';
    const source =
      '// ' +
      'a'.repeat(55 * 1024) +
      '\r\nconst limit = 10;\r\nconst active = false;\r\n';
    for (let i = 1; i <= 100; i++) {
      const name = 'file' + String(i).padStart(3, '0') + '.ts';
      writeFileSync(join(root, name), name === path ? source : 'other', {
        mode: 0o755,
      });
    }
    git('add', '.');
    git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.test',
      'commit',
      '-qm',
      'base',
    );
    const parent = git('rev-parse', 'HEAD').trim();
    const expectedBlob = git('rev-parse', 'HEAD:' + path).trim();
    writeFileSync(join(root, path), 'checkout only');
    let step = 0;
    const provider: ModelProvider = {
      capabilities: { structuredOutput: false },
      stream() {
        throw new Error('Unexpected stream');
      },
      async generate({ messages }) {
        step++;
        const last = messages.at(-1)?.content;
        if (step === 1) {
          return {
            text: '',
            usage: {},
            toolCalls: [
              {
                name: CandidateTool.SEARCH,
                arguments: { query: 'limit = 10' },
              },
            ],
          };
        }
        if (step === 2) {
          expect(last).toContain(path);
          return {
            text: '',
            usage: {},
            toolCalls: [
              {
                name: CandidateTool.READ,
                arguments: { path, startLine: 2, endLine: 3 },
              },
            ],
          };
        }
        if (step === 3) {
          expect(last).toContain(expectedBlob);
          expect(last).toContain('2 | const limit = 10;');
          return {
            text: '',
            usage: {},
            toolCalls: [
              {
                name: CandidateTool.PATCH,
                arguments: {
                  path,
                  expectedBlob,
                  replacements: [
                    { oldText: 'limit = 10', newText: 'limit = 20' },
                    { oldText: 'active = false', newText: 'active = true' },
                  ],
                },
              },
            ],
          };
        }
        return { text: '完成', usage: {} };
      },
    };
    const candidate = await generateTaskCandidate({
      root,
      parent,
      candidateId: 'large-file',
      goal: 'Update limit and active',
      model: 'fake',
      provider,
    });
    expect(git('show', candidate.tree + ':' + path)).toBe(
      source
        .replace('limit = 10', 'limit = 20')
        .replace('active = false', 'active = true'),
    );
    expect(git('ls-tree', candidate.tree, path)).toContain('100755');
    expect(git('diff', '--', path)).toContain('checkout only');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
