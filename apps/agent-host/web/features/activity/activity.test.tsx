// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  ActivityStatus,
  WorkspaceMode,
  type HostOverview,
  type TaskDetail,
} from '../../../src/ui-contract.js';
import {
  createFakeActivityTransport,
  createFakeHostClient,
} from '../../api/fake-host-client.js';
import { createWorkbenchQueryClient } from '../../api/query-client.js';
import { queryKeys } from '../../api/query-keys.js';
import { TaskCacheCoordinator } from '../../api/task-cache.js';
import {
  ActivityProvider,
  useActiveRun,
  useActivityStatus,
  useCancelRun,
} from './ActivityProvider.js';
import { ConnectionStatus } from './activity-store.js';

afterEach(cleanup);

function makeTask(taskId: string, revision: number): TaskDetail {
  return {
    taskId,
    parent: 'a'.repeat(40),
    workspace: { path: '/workspace', mode: WorkspaceMode.DIRECTORY },
    goal: 'goal',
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
    delivery: null,
    currentPolicyId: null,
  };
}

function Probe({ requestId }: { requestId: string }) {
  const { connectionStatus, restarted } = useActivityStatus();
  const run = useActiveRun(requestId);
  const cancelRun = useCancelRun();
  return (
    <div>
      <span data-testid="status">{connectionStatus}</span>
      <span data-testid="restarted">{String(restarted)}</span>
      <span data-testid="reply">{run?.reply ?? ''}</span>
      <button
        type="button"
        onClick={() => {
          if (run) {
            void cancelRun(run.id);
          }
        }}
      >
        Stop
      </button>
    </div>
  );
}

it('handles disconnect recovery, event gaps, Host restart, out-of-order seq, and unmount without cancelling Host runs', async () => {
  const queryClient = createWorkbenchQueryClient();
  const taskCache = new TaskCacheCoordinator();
  const fakeHost = createFakeHostClient({
    overview: {
      taskIds: ['task-1'],
      tasks: [{ taskId: 'task-1', goal: 'goal' }],
      canStart: true,
      canVerify: true,
      workspace: { path: '/workspace', mode: WorkspaceMode.DIRECTORY },
      workspaceUnavailable: false,
    },
    tasks: {
      'task-1': makeTask('task-1', 2),
    },
  });
  const fakeActivity = createFakeActivityTransport();
  const requestId = '00000000-0000-4000-8000-000000000111';
  const runId = '00000000-0000-4000-8000-000000000222';

  const { unmount } = render(
    <ActivityProvider
      transport={fakeActivity.transport}
      client={fakeHost.client}
      queryClient={queryClient}
      taskCache={taskCache}
      getFocusedTaskId={() => 'task-1'}
    >
      <Probe requestId={requestId} />
    </ActivityProvider>,
  );

  expect(fakeActivity.subscriberCount()).toBe(1);
  expect(screen.getByTestId('status').textContent).toBe(
    ConnectionStatus.CONNECTING,
  );

  // Initial snapshot with streaming reply for requestId.
  act(() => {
    fakeActivity.emitSnapshot(
      fakeActivity.makeSnapshot({
        seq: 1,
        active: [
          {
            id: runId,
            label: '生成候选',
            status: ActivityStatus.RUNNING,
            startedAt: 100,
            requestId,
            reply: 'partial stream',
          },
        ],
      }),
    );
  });
  expect(screen.getByTestId('status').textContent).toBe(
    ConnectionStatus.CONNECTED,
  );
  expect(screen.getByTestId('reply').textContent).toBe('partial stream');

  // Strictly older seq from same Host is ignored.
  act(() => {
    fakeActivity.emitSnapshot(
      fakeActivity.makeSnapshot({
        seq: 0,
        active: [],
      }),
    );
  });
  expect(screen.getByTestId('reply').textContent).toBe('partial stream');

  // Disconnect -> RECONNECTING, then reconnect triggers full overview (including canVerify) + task refresh.
  act(() => {
    fakeActivity.emitDisconnect(new Error('offline'));
  });
  expect(screen.getByTestId('status').textContent).toBe(
    ConnectionStatus.RECONNECTING,
  );

  act(() => {
    fakeActivity.emitSnapshot(
      fakeActivity.makeSnapshot({
        seq: 2,
        active: [],
        events: [
          {
            seq: 2,
            id: runId,
            label: '生成候选',
            status: ActivityStatus.COMPLETED,
            at: 200,
          },
        ],
      }),
    );
  });
  await vi.waitFor(() => {
    const overview = queryClient.getQueryData<HostOverview>(
      queryKeys.overview(),
    );
    expect(overview?.canVerify).toBe(true);
    expect(
      queryClient.getQueryData<TaskDetail>(queryKeys.task('task-1'))?.snapshot
        .revision,
    ).toBe(2);
  });

  // Host restart (new hostId) marks restarted, resets epoch, and accepts lower revision 0.
  fakeHost.setTask(makeTask('task-1', 0));
  act(() => {
    fakeActivity.emitSnapshot(
      fakeActivity.makeSnapshot({
        hostId: '00000000-0000-4000-8000-000000000999',
        seq: 1,
        active: [],
        events: [],
      }),
    );
  });
  expect(screen.getByTestId('restarted').textContent).toBe('true');
  await vi.waitFor(() => {
    expect(
      queryClient.getQueryData<TaskDetail>(queryKeys.task('task-1'))?.snapshot
        .revision,
    ).toBe(0);
  });

  // Unmounting cleans up subscription without cancelling Host runs.
  unmount();
  expect(fakeActivity.subscriberCount()).toBe(0);
  expect(fakeHost.calls.some((call) => call.method === 'cancelRun')).toBe(
    false,
  );
  queryClient.clear();
});
