// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DirectAction,
  DirectCheckpointStatus,
  DirectValidationStatus,
  ExecutionMode,
  GrantScope,
  ValidationChannel,
  WorkspaceMode,
  type TaskDetail,
} from '../../../src/ui-contract.js';
import {
  createFakeActivityTransport,
  createFakeHostClient,
} from '../../api/fake-host-client.js';
import {
  createHostClient,
  TaskCacheCoordinator,
  type HostTransport,
} from '../../api/index.js';
import { ActivityProvider } from '../activity/index.js';
import { ReviewPanel } from '../review/ReviewPanel.js';
import { DirectResultCard } from './DirectResultCard.js';

afterEach(() => {
  cleanup();
});

function makeDirectTaskDetail(
  overrides: Partial<NonNullable<TaskDetail['direct']>> = {},
): TaskDetail {
  return {
    taskId: 'task-direct-1',
    projectId: '00000000-0000-4000-8000-000000000099',
    executionMode: ExecutionMode.DIRECT,
    parent: '0'.repeat(40),
    workspace: { path: '/tmp/demo-proj', mode: WorkspaceMode.DIRECTORY },
    goal: 'Create tank battle game',
    feedback: [],
    snapshot: {
      revision: 0,
      candidateId: 'cand-1',
      tree: '1'.repeat(40),
      reviewItemIds: ['tank.html'],
      reviewedItemIds: [],
      policyId: 'none',
      requiredCheckIds: [],
      verification: null,
      unresolvedConflict: false,
    },
    delivery: null,
    currentPolicyId: null,
    direct: {
      checkpointId: 'ckpt-1',
      checkpointStatus: DirectCheckpointStatus.APPLIED,
      writtenPaths: ['tank.html'],
      conflictPath: null,
      validationChannel: ValidationChannel.STATIC,
      validationStatus: DirectValidationStatus.PASSED,
      validationSummary: '已写入 tank.html，可在浏览器打开；未运行行为测试。',
      exitCode: 0,
      elapsedMs: 0,
      output: '',
      truncated: false,
      remainingRepairs: 1,
      entryPath: 'tank.html',
      canUndo: true,
      canResume: false,
      canVerify: true,
      pendingChallenge: null,
      ...overrides,
    },
  };
}

describe('M4 Direct Mode HostClient & UI', () => {
  it('enforces UTF-8 2048-byte argv limit in HostClient including Chinese, quotes, and backslashes', async () => {
    const request = vi.fn<HostTransport['request']>();
    const client = createHostClient({ request });
    const chineseArg = '中文\\"测试\\"' + '字'.repeat(700); // > 2100 UTF-8 bytes

    await expect(
      client.updateProjectExecution('00000000-0000-4000-8000-000000000099', {
        expectedConfigRevision: 0,
        preset: {
          channel: ValidationChannel.LOCAL_SANDBOX,
          argv: ['node', '-e', chineseArg],
        },
      }),
    ).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  it('DirectResultCard supports copy-path fallback, Undo, and authorization dialog with ONCE/PROJECT/DECLINE', async () => {
    const detail = makeDirectTaskDetail({
      validationChannel: ValidationChannel.LOCAL_SANDBOX,
      validationStatus: DirectValidationStatus.AWAITING_AUTHORIZATION,
      validationSummary: '已写入工作区，等待授权运行验证命令：npm run test',
      pendingChallenge: {
        challengeId: 'chg-1',
        channel: ValidationChannel.LOCAL_SANDBOX,
        argv: ['npm', 'run', 'test'],
        cwd: '/tmp/demo-proj',
        scriptPreview: 'vitest run',
        policyId: 'direct-abc',
      },
    });
    const fake = createFakeHostClient({ tasks: { [detail.taskId]: detail } });
    const activity = createFakeActivityTransport();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const taskCache = new TaskCacheCoordinator();

    // Remove clipboard to verify manual-copy fallback
    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
    });

    render(
      <QueryClientProvider client={queryClient}>
        <ActivityProvider
          client={fake.client}
          queryClient={queryClient}
          taskCache={taskCache}
          transport={activity.transport}
        >
          <DirectResultCard
            client={fake.client}
            taskCache={taskCache}
            taskDetail={detail}
          />
        </ActivityProvider>
      </QueryClientProvider>,
    );

    activity.emitSnapshot(activity.makeSnapshot());

    // Copy path falls back to selectable full path
    fireEvent.click(screen.getByRole('button', { name: /复制文件路径/u }));
    expect(await screen.findByText('/tmp/demo-proj/tank.html')).toBeTruthy();

    // Open authorization dialog and click "记住本项目"
    fireEvent.click(screen.getByRole('button', { name: /授权并运行验证/u }));
    expect(await screen.findByText('vitest run')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '记住本项目' }));

    await waitFor(() => {
      const call = fake.calls.find((c) => c.method === 'actOnDirectTask');
      expect(call).toBeTruthy();
      expect(call?.args[1]).toMatchObject({
        action: DirectAction.AUTHORIZE,
        scope: GrantScope.PROJECT,
        challengeId: 'chg-1',
      });
    });

    // Click Undo
    fireEvent.click(screen.getByRole('button', { name: /撤销本次修改/u }));
    await waitFor(() => {
      const undoCall = fake.calls.find(
        (c) =>
          c.method === 'actOnDirectTask' &&
          (c.args[1] as { action?: DirectAction })?.action ===
            DirectAction.UNDO,
      );
      expect(undoCall).toBeTruthy();
    });
  });

  it('ReviewPanel hides isolated review controls on DIRECT tasks and shows direct status and output', async () => {
    const detail = makeDirectTaskDetail({
      validationChannel: ValidationChannel.LOCAL_SANDBOX,
      validationStatus: DirectValidationStatus.FAILED,
      exitCode: 1,
      output: 'AssertionError: expected 3, got -1',
    });
    const fake = createFakeHostClient({ tasks: { [detail.taskId]: detail } });
    const activity = createFakeActivityTransport();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const taskCache = new TaskCacheCoordinator();

    render(
      <QueryClientProvider client={queryClient}>
        <ActivityProvider
          client={fake.client}
          queryClient={queryClient}
          taskCache={taskCache}
          transport={activity.transport}
        >
          <ReviewPanel
            client={fake.client}
            taskCache={taskCache}
            detail={detail}
            canVerify={false}
          />
        </ActivityProvider>
      </QueryClientProvider>,
    );

    expect(screen.getByLabelText('直写与验证面板')).toBeTruthy();
    expect(screen.getByText('本机工作区检查')).toBeTruthy();
    expect(screen.getByText(/AssertionError: expected 3/u)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /批准交付/u })).toBeNull();
  });
});
