import { ModelError, ModelErrorCode } from '@ts-code-agent/core';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CandidateProposalMissing } from '@ts-code-agent/code-agent';
import { expect, it } from 'vitest';
import { createTaskHost } from './task-host.js';
import type { RunTask } from './run-task.js';
import { TaskStateStore } from './task-state.js';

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
  ) => {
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
        feedback: [
          { text: 'Accepted adjustment', candidateId: 'second-candidate' },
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
