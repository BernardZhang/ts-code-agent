import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CandidateProposalMissing } from '@ts-code-agent/code-agent';
import { expect, it } from 'vitest';
import { createTaskHost } from '../task-host.js';
import { resolveWorkspace } from '../workspace.js';
import { ExecutionMode } from '../shared-contract.js';
import {
  TurnIntent,
  TurnStatus,
  conversationSnapshotSchema,
} from './contract.js';

it('persists a reply and supplies the previous turns after restart, with idempotent submission', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'conversation-service-'));
  const workspace = await resolveWorkspace(dir);
  const id = randomUUID();
  const path = '/api/conversations/' + id;
  const history: string[][] = [];
  const start = () =>
    createTaskHost(
      join(dir, 'host.db'),
      async (
        goal,
        _signal,
        _previous,
        _progress,
        _reserve,
        _context,
        _model,
        _reply,
        _tokens,
        session,
      ) => {
        history.push(session?.turns.map((t) => t.reply) ?? []);
        throw new CandidateProposalMissing('reply ' + goal);
      },
      undefined,
      undefined,
      () => workspace,
    );
  let host = await start();
  const post = (route: string, input: object) =>
    host.request('POST', route, 'application/json', JSON.stringify(input));
  const submit = async (text: string) => {
    const body = {
      requestId: randomUUID(),
      text,
      intent: TurnIntent.AUTO,
      references: [],
      model: null,
      expected: null,
    };
    const result = await post(path + '/turns', body);
    expect(result.status).toBe(202);
    expect(await post(path + '/turns', body)).toEqual(result);
    expect(
      (await post(path + '/turns', { ...body, text: 'different' })).status,
    ).toBe(409);
    await expect
      .poll(
        async () =>
          conversationSnapshotSchema
            .parse(JSON.parse((await host.request('GET', path)).body))
            .turns.at(-1)?.status,
      )
      .toBe(TurnStatus.COMPLETED);
  };
  try {
    expect(
      (
        await post('/api/conversations', {
          conversationId: id,
          projectId: null,
          workspaceIdentity: workspace.identity,
          executionMode: ExecutionMode.ISOLATED_REVIEW,
          configRevision: 0,
        })
      ).status,
    ).toBe(201);
    await submit('A');
    await host.close();
    host = await start();
    await submit('B');
    await submit('C');
    expect(history).toEqual([[], ['reply A'], ['reply A', 'reply B']]);
  } finally {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('binds a candidate to its conversation and preserves the task across a revision', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'conversation-candidate-'));
  const workspace = await resolveWorkspace(dir);
  const id = randomUUID();
  let revision = 0;
  const host = await createTaskHost(
    join(dir, 'state.db'),
    async () => {
      const candidateId = 'candidate-' + revision++;
      return {
        taskId: 'task-' + revision,
        task: {
          root: dir,
          parent: 'a'.repeat(40),
          expected: null,
          snapshot: {
            revision: 0,
            candidateId,
            tree: 'b'.repeat(40),
            reviewItemIds: [],
            reviewedItemIds: [],
            policyId: 'fixture',
            requiredCheckIds: [],
            verification: null,
            unresolvedConflict: false,
          },
        },
      };
    },
    undefined,
    undefined,
    () => workspace,
  );
  const path = '/api/conversations/' + id;
  const post = (route: string, input: object) =>
    host.request('POST', route, 'application/json', JSON.stringify(input));
  try {
    await post('/api/conversations', {
      conversationId: id,
      workspaceIdentity: workspace.identity,
      projectId: null,
      executionMode: ExecutionMode.ISOLATED_REVIEW,
      configRevision: 0,
    });
    const submit = async (expected: object | null) => {
      const result = await post(path + '/turns', {
        text: 'update',
        references: [],
        requestId: randomUUID(),
        intent: TurnIntent.AUTO,
        expected,
        model: null,
      });
      expect(result.status).toBe(202);
      await expect
        .poll(() => host.ledger.snapshot(id).conversation.active)
        .toBeNull();
      return host.ledger.snapshot(id);
    };
    const first = await submit(null);
    expect(first.conversation.current).toMatchObject({
      taskId: 'task-1',
      revision: 0,
      candidateId: 'candidate-0',
    });
    const second = await submit(first.conversation.current);
    expect(second.conversation.current).toMatchObject({
      taskId: 'task-1',
      revision: 1,
      candidateId: 'candidate-1',
    });
    expect(second.turns.map((t) => t.status)).toEqual([
      TurnStatus.COMPLETED,
      TurnStatus.COMPLETED,
    ]);
  } finally {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  }
});
