import {
  EMessageRole,
  ModelError,
  ModelErrorCode,
  type ModelProvider,
  type ModelRequest,
} from '@ts-code-agent/core';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { CandidateProposalMissing } from '@ts-code-agent/code-agent';
import { expect, it } from 'vitest';
import { createTaskHost } from './task-host.js';
import { configuredTaskRunner, type RunTask } from './run-task.js';
import { TaskStateStore } from './task-state.js';
import { HOST_REQUEST_BODY_LIMIT, HostErrorCode } from './ui-contract.js';
import { VERIFY_CHECK } from './verify-task.js';

const execFileAsync = promisify(execFile);

it('provides configured MCP tools to the task model and returns the tool result in the conversation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agent-host-mcp-'));
  const repo = join(dir, 'repo');
  const config = join(dir, 'mcp.json');
  const name = 'mcp_demo_demo_version';
  try {
    await execFileAsync('git', ['init', repo]);
    await execFileAsync('git', [
      '-C',
      repo,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '--allow-empty',
      '-m',
      'init',
    ]);
    await writeFile(
      config,
      JSON.stringify({
        servers: [
          {
            id: 'demo',
            command: process.execPath,
            args: [resolve('packages/adapters/dist/mcp/demo-server.js')],
            readOnlyTools: ['demo_version'],
          },
        ],
      }),
    );
    const runner = configuredTaskRunner(
      dir,
      {
        AGENT_UI_WORKSPACE: repo,
        AGENT_MCP_CONFIG: config,
      },
      undefined,
      {
        provider: {
          capabilities: { structuredOutput: false },
          stream() {
            throw new Error('unused');
          },
          async generate(request) {
            expect(request.tools?.some((tool) => tool.name === name)).toBe(
              true,
            );
            const result = request.messages.find(
              (message) => message.role === EMessageRole.TOOL,
            );
            if (result) {
              expect(JSON.parse(result.content)).toEqual({
                success: true,
                output: '0.1.0',
              });
              return { text: '0.1.0', usage: {} };
            }
            return {
              text: '',
              usage: {},
              toolCalls: [{ name, arguments: { format: 'plain' } }],
            };
          },
        },
      },
    );
    const host = await createTaskHost(join(dir, 'host.db'), runner);
    try {
      const response = await host.request(
        'POST',
        '/api/tasks',
        'application/json',
        JSON.stringify({ goal: '查询版本' }),
      );
      expect(response.status).toBe(200);
      expect(JSON.parse(response.body)).toMatchObject({ reply: '0.1.0' });
    } finally {
      await host.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('retains successful task inputs across restart and keeps old records readable', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agent-task-conversation-'));
  const path = join(dir, 'host.db');
  const task = {
    root: dir,
    parent: 'a'.repeat(40),
    expected: null,
    snapshot: {
      revision: 0,
      candidateId: 'first-candidate',
      tree: 'b'.repeat(40),
      reviewItemIds: [],
      reviewedItemIds: [],
      policyId: 'policy-1',
      requiredCheckIds: [],
      verification: null,
      unresolvedConflict: false,
    },
  };
  const run: RunTask = async (
    goal,
    _signal,
    previous,
    _progress,
    _reserve,
    _context,
    selectedModel,
    _reply,
    onInputTokens,
  ) => {
    onInputTokens?.(previous ? 23 : 9);
    onInputTokens?.(0);
    if (goal === 'Original goal' || goal === 'Accepted adjustment') {
      expect(selectedModel).toBe(
        goal === 'Original goal' ? 'first:latest' : 'second:latest',
      );
    }
    if (goal === 'Failed attempt') {
      throw new CandidateProposalMissing();
    }
    if (goal === 'Clarify') {
      throw new CandidateProposalMissing('Which limit should change?');
    }
    return {
      taskId: 'new-task',
      task: previous
        ? {
            ...task,
            snapshot: { ...task.snapshot, candidateId: 'second-candidate' },
          }
        : task,
    };
  };
  try {
    const state = new TaskStateStore(path);
    try {
      state.register('old-task', task);
    } finally {
      state.close();
    }
    const host = await createTaskHost(
      path,
      run,
      undefined,
      undefined,
      undefined,
      async () => ({
        models: ['first:latest', 'second:latest'],
        defaultModel: 'first:latest',
      }),
    );
    try {
      const post = (route: string, value: object) =>
        host.request('POST', route, 'application/json', JSON.stringify(value));
      expect(
        (
          await post('/api/tasks', {
            goal: 'Original goal',
            model: 'first:latest',
          })
        ).status,
      ).toBe(201);
      const catalog = await host.request('GET', '/api/models');
      expect(JSON.parse(catalog.body).models).toEqual([
        'first:latest',
        'second:latest',
      ]);
      expect(
        (
          await post('/api/tasks', {
            goal: 'Other goal',
            model: 'removed:latest',
          })
        ).status,
      ).toBe(409);
      const revise = (feedback: string) =>
        post('/api/tasks/new-task/revise', {
          revision: 0,
          feedback,
          model: 'second:latest',
        });
      const failed = await revise('Failed attempt');
      expect(failed.status).toBe(422);
      expect(JSON.parse(failed.body)).toMatchObject({
        code: 'candidateProposalMissing',
      });
      const clarification = await revise('Clarify');
      expect(clarification.status).toBe(200);
      expect(JSON.parse(clarification.body)).toEqual({
        reply: 'Which limit should change?',
        inputTokens: [23, 0],
      });
      expect((await revise('Accepted adjustment')).status).toBe(201);
      expect((await revise('Stale attempt')).status).toBe(409);
    } finally {
      await host.close();
    }

    const restarted = await createTaskHost(path);
    try {
      const get = async (route: string) => {
        const response = await restarted.request('GET', route);
        expect(response.status).toBe(200);
        return JSON.parse(response.body);
      };
      expect(await get('/api/tasks')).toMatchObject({
        taskIds: ['new-task', 'old-task'],
        tasks: [
          { taskId: 'new-task', goal: 'Original goal' },
          { taskId: 'old-task', goal: null },
        ],
      });
      expect(await get('/api/tasks/old-task')).toMatchObject({
        goal: null,
        feedback: [],
      });
      expect(await get('/api/tasks/new-task')).toMatchObject({
        goal: 'Original goal',
        inputTokens: [9, 0],
        feedback: [
          {
            text: 'Accepted adjustment',
            candidateId: 'second-candidate',
            inputTokens: [23, 0],
          },
        ],
        snapshot: { candidateId: 'second-candidate' },
      });
    } finally {
      await restarted.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('returns a conversational reply and allows a follow-up without registering a candidate', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agent-task-reply-'));
  const run: RunTask = async (
    goal,
    _signal,
    _previous,
    _progress,
    _reserve,
    context,
  ) => {
    if (goal === 'Use the daily limit') {
      expect(context).toEqual({
        prompt: 'Which limit?',
        reply: 'Daily or hourly?',
      });
    }
    throw new CandidateProposalMissing(
      goal === 'Which limit?' ? 'Daily or hourly?' : 'I found the daily limit.',
    );
  };
  const host = await createTaskHost(join(dir, 'host.db'), run);
  try {
    const post = (body: object) =>
      host.request(
        'POST',
        '/api/tasks',
        'application/json',
        JSON.stringify(body),
      );
    const first = await post({ goal: 'Which limit?' });
    expect(first.status).toBe(200);
    expect(JSON.parse(first.body)).toEqual({ reply: 'Daily or hourly?' });
    const next = await post({
      goal: 'Use the daily limit',
      context: { prompt: 'Which limit?', reply: 'Daily or hourly?' },
    });
    expect(next.status).toBe(200);
    expect(JSON.parse(next.body)).toEqual({
      reply: 'I found the daily limit.',
    });
    expect(
      JSON.parse((await host.request('GET', '/api/tasks')).body).taskIds,
    ).toEqual([]);
  } finally {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('reports model failures in the response and terminal activity without exposing raw errors', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agent-diagnostic-'));
  const host = await createTaskHost(join(dir, 'host.db'), async () => {
    throw new ModelError(
      ModelErrorCode.NETWORK,
      'private fixture upstream text',
    );
  });
  try {
    const result = await host.request(
      'POST',
      '/api/tasks',
      'application/json',
      JSON.stringify({ goal: 'Update the limit' }),
    );
    expect(result.status).toBe(422);
    expect(JSON.parse(result.body)).toMatchObject({
      code: 'candidateModelNetwork',
      detail: expect.stringContaining('Ollama'),
    });
    expect(result.body).not.toContain('private fixture');
    const last = host.activity.snapshot().events.at(-1);
    expect(last?.label).toContain('Ollama');
    expect(last?.label).not.toContain('private fixture');
  } finally {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  }
});

function deferredVoid() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it('runs independent creates and checks concurrently while reserving each task for its active operation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agent-parallel-tasks-'));
  const createStarted = [deferredVoid(), deferredVoid()];
  const releaseCreates = deferredVoid();
  const checkStarted = [deferredVoid(), deferredVoid()];
  const releaseChecks = deferredVoid();
  const run: RunTask = async (goal) => {
    const index = goal === 'First task' ? 0 : 1;
    createStarted[index]?.resolve();
    await releaseCreates.promise;
    return {
      taskId: `task-${index}`,
      task: {
        root: dir,
        parent: 'a'.repeat(40),
        expected: null,
        snapshot: {
          revision: 0,
          candidateId: `candidate-${index}`,
          tree: (index === 0 ? 'b' : 'c').repeat(40),
          reviewItemIds: [],
          reviewedItemIds: [],
          policyId: 'fixture-policy',
          requiredCheckIds: [VERIFY_CHECK],
          verification: null,
          unresolvedConflict: false,
        },
      },
    };
  };
  const host = await createTaskHost(join(dir, 'host.db'), run, {
    policyId: 'fixture-policy',
    async check(_root, tree) {
      checkStarted[tree.startsWith('b') ? 0 : 1]?.resolve();
      await releaseChecks.promise;
      return { exitCode: 0, elapsedMs: 1, output: '' };
    },
  });
  try {
    const post = (route: string, value: object) =>
      host.request('POST', route, 'application/json', JSON.stringify(value));
    const first = post('/api/tasks', { goal: 'First task' });
    await createStarted[0]?.promise;
    const second = post('/api/tasks', { goal: 'Second task' });
    expect(
      await Promise.race([
        createStarted[1]?.promise.then(() => 'started'),
        second.then(({ status }) => status),
      ]),
    ).toBe('started');
    expect(host.activity.snapshot().active).toHaveLength(2);
    releaseCreates.resolve();
    expect(
      (await Promise.all([first, second])).map(({ status }) => status),
    ).toEqual([201, 201]);

    const firstCheck = post('/api/tasks/task-0/verify', { revision: 0 });
    await checkStarted[0]?.promise;
    const secondCheck = post('/api/tasks/task-1/verify', { revision: 0 });
    expect(
      await Promise.race([
        checkStarted[1]?.promise.then(() => 'started'),
        secondCheck.then(({ status }) => status),
      ]),
    ).toBe('started');
    expect(
      (
        await post('/api/tasks/task-0/revise', {
          revision: 1,
          feedback: 'Change',
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await post('/api/tasks/task-0/approve', {
          revision: 1,
          requestId: 'approve-1',
        })
      ).status,
    ).toBe(409);
    releaseChecks.resolve();
    expect(
      (await Promise.all([firstCheck, secondCheck])).map(
        ({ status }) => status,
      ),
    ).toEqual([200, 200]);
  } finally {
    releaseCreates.resolve();
    releaseChecks.resolve();
    await host.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('enforces 32,768 UTF-8 byte body limit and allows 5 consecutive user revisions while rejecting stale revisions', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agent-task-limits-'));
  let candidateCounter = 0;
  const run: RunTask = async () => {
    candidateCounter += 1;
    return {
      taskId: 'task-rev',
      task: {
        root: dir,
        parent: 'a'.repeat(40),
        expected: null,
        snapshot: {
          revision: 0,
          candidateId: `cand-${candidateCounter}`,
          tree: 'b'.repeat(40),
          reviewItemIds: [],
          reviewedItemIds: [],
          policyId: 'policy-1',
          requiredCheckIds: [],
          verification: null,
          unresolvedConflict: false,
        },
      },
    };
  };
  const host = await createTaskHost(join(dir, 'host.db'), run);
  try {
    // 32,768 exact UTF-8 bytes including Chinese + escaped quote passes; 32,769 fails
    const baseBytes = Buffer.byteLength(JSON.stringify({ goal: '' }), 'utf8');
    const escapedBytes =
      Buffer.byteLength(JSON.stringify({ goal: '中"' }), 'utf8') - baseBytes;
    const exactGoal =
      '中"' + 'a'.repeat(HOST_REQUEST_BODY_LIMIT - baseBytes - escapedBytes);
    const exactBody = JSON.stringify({ goal: exactGoal });
    expect(Buffer.byteLength(exactBody, 'utf8')).toBe(HOST_REQUEST_BODY_LIMIT);

    const okCreate = await host.request(
      'POST',
      '/api/tasks',
      'application/json',
      exactBody,
    );
    expect(okCreate.status).toBe(201);

    const oversizedBody = JSON.stringify({ goal: exactGoal + 'a' });
    expect(Buffer.byteLength(oversizedBody, 'utf8')).toBe(
      HOST_REQUEST_BODY_LIMIT + 1,
    );
    const rejectedCreate = await host.request(
      'POST',
      '/api/tasks',
      'application/json',
      oversizedBody,
    );
    expect(rejectedCreate.status).toBe(400);

    // 5 consecutive user revisions succeed
    for (let rev = 0; rev < 5; rev += 1) {
      const res = await host.request(
        'POST',
        '/api/tasks/task-rev/revise',
        'application/json',
        JSON.stringify({
          revision: rev,
          feedback: `User revision #${rev + 1}`,
        }),
      );
      expect(res.status).toBe(201);
    }

    // Stale revision returns 409
    const stale = await host.request(
      'POST',
      '/api/tasks/task-rev/revise',
      'application/json',
      JSON.stringify({ revision: 3, feedback: 'Stale revision' }),
    );
    expect(stale.status).toBe(409);
    expect(JSON.parse(stale.body).code).toBe(HostErrorCode.STALE_REVISION);
  } finally {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('forwards >4,096-char Chinese input verbatim through configuredTaskRunner and reports context budget error when too small', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agent-runner-long-cn-'));
  const repoDir = join(dir, 'repo');
  const stateDir = join(dir, 'state');
  await execFileAsync('git', ['init', repoDir]);
  await execFileAsync('git', [
    '-C',
    repoDir,
    'config',
    'user.email',
    'test@example.com',
  ]);
  await execFileAsync('git', ['-C', repoDir, 'config', 'user.name', 'Test']);
  await writeFile(join(repoDir, 'README.md'), '# hello\n', 'utf8');
  await execFileAsync('git', ['-C', repoDir, 'add', '.']);
  await execFileAsync('git', ['-C', repoDir, 'commit', '-m', 'init']);

  const receivedRequests: ModelRequest[] = [];
  const fakeProvider: ModelProvider = {
    stream() {
      throw new Error('Expected non-streaming generation');
    },
    capabilities: { structuredOutput: false },
    async generate(request) {
      receivedRequests.push(request);
      return {
        text: '收到你的长中文需求。',
        usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
      };
    },
  };

  // 4,500 Chinese chars = 13,500 UTF-8 bytes (> 4,096 chars, <= 32 KiB)
  const longChineseGoal = '请详细解释当前仓库结构并检查配置项。'.repeat(250);
  expect(longChineseGoal.length).toBeGreaterThan(4096);

  try {
    const runner = configuredTaskRunner(
      stateDir,
      {
        AGENT_UI_WORKSPACE: repoDir,
        AGENT_CONTEXT_LENGTH: '65536',
      },
      undefined,
      { provider: fakeProvider },
    );
    expect(runner).toBeDefined();

    const host = await createTaskHost(join(dir, 'host.db'), runner);
    try {
      const res = await host.request(
        'POST',
        '/api/tasks',
        'application/json',
        JSON.stringify({ goal: longChineseGoal }),
      );
      expect(res.status).toBe(200);
      expect(JSON.parse(res.body)).toMatchObject({
        reply: '收到你的长中文需求。',
      });
      expect(receivedRequests.length).toBeGreaterThanOrEqual(1);
      const userMessage = receivedRequests[0]?.messages.find(
        (m) => m.role === EMessageRole.USER,
      );
      expect(userMessage?.content).toContain(longChineseGoal);
    } finally {
      await host.close();
    }

    // Small context length triggers context budget error (422 CANDIDATE_CONTEXT_LIMIT)
    const tightRunner = configuredTaskRunner(
      stateDir,
      {
        AGENT_UI_WORKSPACE: repoDir,
        AGENT_CONTEXT_LENGTH: '2048',
      },
      undefined,
      { provider: fakeProvider },
    );
    const tightHost = await createTaskHost(
      join(dir, 'host-tight.db'),
      tightRunner,
    );
    try {
      const res = await tightHost.request(
        'POST',
        '/api/tasks',
        'application/json',
        JSON.stringify({ goal: longChineseGoal }),
      );
      expect(res.status).toBe(422);
      expect(JSON.parse(res.body)).toMatchObject({
        code: HostErrorCode.CANDIDATE_CONTEXT_LIMIT,
      });
    } finally {
      await tightHost.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
