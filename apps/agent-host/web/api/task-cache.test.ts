import { expect, it } from 'vitest';
import {
  HostErrorCode,
  IntentStatus,
  WorkspaceMode,
  type TaskDetail,
} from '../../src/ui-contract.js';
import { createDeferred, createFakeHostClient } from './fake-host-client.js';
import { HostRequestError } from './host-error.js';
import {
  createWorkbenchQueryClient,
  shouldRetryReadQuery,
} from './query-client.js';
import { queryKeys } from './query-keys.js';
import { mergeTaskDetail, TaskCacheCoordinator } from './task-cache.js';

function makeTaskDetail(
  taskId: string,
  revision: number,
  deliveryStatus: IntentStatus | null = null,
): TaskDetail {
  return {
    taskId,
    parent: 'a'.repeat(40),
    workspace: { path: '/workspace', mode: WorkspaceMode.DIRECTORY },
    goal: 'test goal',
    feedback: [],
    snapshot: {
      revision,
      candidateId: `cand-${revision}`,
      tree: 'b'.repeat(40),
      reviewItemIds: ['item-1'],
      reviewedItemIds: [],
      policyId: 'policy-1',
      requiredCheckIds: [],
      verification: null,
      unresolvedConflict: false,
    },
    delivery: deliveryStatus
      ? { status: deliveryStatus, ref: null, commit: null }
      : null,
    currentPolicyId: null,
  };
}

it('rejects older revisions and resolves same-revision out-of-order reads by readSeq', () => {
  const rev8Pending = {
    taskId: 'task-1',
    epoch: 1,
    readSeq: 1,
    detail: makeTaskDetail('task-1', 8, IntentStatus.PENDING),
  };
  for (const terminal of [
    IntentStatus.PUBLISHED,
    IntentStatus.CONFLICT,
    IntentStatus.WITHDRAWN,
  ]) {
    const rev8Terminal = {
      taskId: 'task-1',
      epoch: 1,
      readSeq: 2,
      detail: makeTaskDetail('task-1', 8, terminal),
    };
    const accepted = mergeTaskDetail(undefined, rev8Terminal, 1);
    expect(accepted?.detail.delivery?.status).toBe(terminal);
    const afterLatePending = mergeTaskDetail(accepted, rev8Pending, 1);
    expect(afterLatePending?.detail.delivery?.status).toBe(terminal);
  }

  const rev9 = {
    taskId: 'task-1',
    epoch: 1,
    readSeq: 3,
    detail: makeTaskDetail('task-1', 9, null),
  };
  const rev7Late = {
    taskId: 'task-1',
    epoch: 1,
    readSeq: 4,
    detail: makeTaskDetail('task-1', 7, null),
  };
  expect(mergeTaskDetail(rev9, rev7Late, 1)?.detail.snapshot.revision).toBe(9);

  const wrongTask = {
    taskId: 'task-1',
    epoch: 1,
    readSeq: 5,
    detail: makeTaskDetail('task-2', 99, null),
  };
  expect(mergeTaskDetail(rev9, wrongTask, 1)?.detail.taskId).toBe('task-1');
});

it('re-establishes a lower revision baseline after Host restart epoch reset and ignores aborted reads', async () => {
  const queryClient = createWorkbenchQueryClient();
  const coordinator = new TaskCacheCoordinator();
  const fake = createFakeHostClient();

  const firstRead = createDeferred<TaskDetail>();
  const secondRead = createDeferred<TaskDetail>();
  let callCount = 0;
  fake.override('getTask', async () => {
    callCount += 1;
    return callCount === 1 ? firstRead.promise : secondRead.promise;
  });

  const p1 = coordinator.fetchTask(queryClient, fake.client, 'task-1');
  const p2 = coordinator.fetchTask(queryClient, fake.client, 'task-1');

  secondRead.resolve(makeTaskDetail('task-1', 8, IntentStatus.PUBLISHED));
  await p2;
  firstRead.resolve(makeTaskDetail('task-1', 8, IntentStatus.PENDING));
  await p1;

  expect(
    queryClient.getQueryData<TaskDetail>(queryKeys.task('task-1'))?.delivery
      ?.status,
  ).toBe(IntentStatus.PUBLISHED);

  // Simulate Host restart with lower revision in a new epoch.
  coordinator.resetEpoch(queryClient);
  fake.override('getTask', async () => makeTaskDetail('task-1', 1, null));
  await coordinator.fetchTask(queryClient, fake.client, 'task-1');
  expect(
    queryClient.getQueryData<TaskDetail>(queryKeys.task('task-1'))?.snapshot
      .revision,
  ).toBe(1);

  // Late commit from old epoch is rejected.
  coordinator.commit(queryClient, {
    taskId: 'task-1',
    epoch: 1,
    readSeq: 99,
    detail: makeTaskDetail('task-1', 50, null),
  });
  expect(
    queryClient.getQueryData<TaskDetail>(queryKeys.task('task-1'))?.snapshot
      .revision,
  ).toBe(1);

  // Aborted read does not write to cache.
  const abortController = new AbortController();
  const abortedRead = createDeferred<TaskDetail>();
  fake.override('getTask', async () => abortedRead.promise);
  const abortedPromise = coordinator.fetchTask(
    queryClient,
    fake.client,
    'task-1',
    abortController.signal,
  );
  abortController.abort();
  abortedRead.resolve(makeTaskDetail('task-1', 2, null));
  await expect(abortedPromise).rejects.toThrow();
  expect(
    queryClient.getQueryData<TaskDetail>(queryKeys.task('task-1'))?.snapshot
      .revision,
  ).toBe(1);

  queryClient.clear();
});

it('retries transient read errors up to twice and disables mutation auto-retry', () => {
  const client = createWorkbenchQueryClient();
  expect(client.getDefaultOptions().mutations?.retry).toBe(false);
  expect(
    shouldRetryReadQuery(
      0,
      new HostRequestError({ status: 503, code: HostErrorCode.HOST_ERROR }),
    ),
  ).toBe(true);
  expect(
    shouldRetryReadQuery(
      2,
      new HostRequestError({ status: 503, code: HostErrorCode.HOST_ERROR }),
    ),
  ).toBe(false);
  expect(
    shouldRetryReadQuery(
      0,
      new HostRequestError({
        status: 409,
        code: HostErrorCode.STALE_REVISION,
      }),
    ),
  ).toBe(false);
  expect(
    shouldRetryReadQuery(0, new DOMException('aborted', 'AbortError')),
  ).toBe(false);
});
