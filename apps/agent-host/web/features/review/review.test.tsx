// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import {
  DeliveryReadinessReason,
  HostErrorCode,
  IntentStatus,
  WorkspaceMode,
  type TaskDetail,
} from '../../../src/ui-contract.js';
import {
  createWorkbenchQueryClient,
  HostRequestError,
  TaskCacheCoordinator,
} from '../../api/index.js';
import {
  createFakeActivityTransport,
  createFakeHostClient,
} from '../../api/fake-host-client.js';
import { ActivityProvider } from '../activity/index.js';
import { ReviewPanel } from './index.js';

afterEach(() => {
  cleanup();
});

function makeTaskDetail(overrides: Partial<TaskDetail> = {}): TaskDetail {
  return {
    taskId: 'task-1',
    goal: '修复构建',
    parent: '0000000000000000000000000000000000000000',
    workspace: { mode: WorkspaceMode.DIRECTORY, path: '/work/demo' },
    feedback: [],
    snapshot: {
      taskId: 'task-1',
      candidateId: 'cand-1',
      revision: 2,
      tree: '1111111111111111111111111111111111111111',
      reviewItemIds: ['item-1'],
      reviewedItemIds: [],
      policyId: 'policy-1',
      requiredCheckIds: ['typecheck'],
      verification: null,
      unresolvedConflict: false,
    } as never,
    delivery: null,
    currentPolicyId: 'policy-1',
    deliveryReadiness: {
      ready: false,
      reasons: [
        DeliveryReadinessReason.REVIEW_REQUIRED,
        DeliveryReadinessReason.VERIFICATION_REQUIRED,
      ],
      candidateId: 'cand-1',
      revision: 2,
      reviewedCount: 0,
      reviewItemCount: 1,
      passedRequiredCheckCount: 0,
      requiredCheckCount: 1,
    },
    ...overrides,
  };
}

describe('P9 Review and Delivery panel', () => {
  it('shows readiness reasons when blocked and allows reviewing & verifying', async () => {
    const user = userEvent.setup();
    const queryClient = createWorkbenchQueryClient();
    const taskCache = new TaskCacheCoordinator();
    const transport = createFakeActivityTransport();
    const detail = makeTaskDetail();
    const fake = createFakeHostClient({ tasks: { 'task-1': detail } });
    const reviewSpy = vi.fn().mockResolvedValue(undefined);
    const verifySpy = vi.fn().mockResolvedValue(undefined);
    fake.override('review', reviewSpy);
    fake.override('verify', verifySpy);

    render(
      <QueryClientProvider client={queryClient}>
        <ActivityProvider
          transport={transport.transport}
          client={fake.client}
          queryClient={queryClient}
          taskCache={taskCache}
        >
          <ReviewPanel
            client={fake.client}
            taskCache={taskCache}
            detail={detail}
            canVerify
          />
        </ActivityProvider>
      </QueryClientProvider>,
    );

    expect(screen.getByText(/审阅进度：0 \/ 1/)).toBeTruthy();
    expect(screen.getByText(/必需验证：0 \/ 1/)).toBeTruthy();
    expect(screen.getByText(/仍有未审阅变更项/)).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: '批准并写入' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    await user.click(screen.getByRole('button', { name: '标记已审阅' }));
    expect(reviewSpy).toHaveBeenCalledWith('task-1', 2, 'item-1');

    await user.click(screen.getByRole('button', { name: '运行隔离验证' }));
    expect(verifySpy).toHaveBeenCalledWith('task-1', 2);
  });

  it('approves with confirmation, reuses idempotent requestId on retry after error, and refreshes task', async () => {
    const user = userEvent.setup();
    const queryClient = createWorkbenchQueryClient();
    const taskCache = new TaskCacheCoordinator();
    const transport = createFakeActivityTransport();
    const detail = makeTaskDetail({
      deliveryReadiness: {
        ready: true,
        reasons: [DeliveryReadinessReason.READY],
        candidateId: 'cand-1',
        revision: 2,
        reviewedCount: 1,
        reviewItemCount: 1,
        passedRequiredCheckCount: 1,
        requiredCheckCount: 1,
      },
    });
    const fake = createFakeHostClient({ tasks: { 'task-1': detail } });
    const requestIds: string[] = [];
    let attempt = 0;
    fake.override('approve', async (_taskId, _rev, requestId) => {
      requestIds.push(requestId);
      attempt += 1;
      if (attempt === 1) {
        throw new HostRequestError({
          status: 409,
          code: HostErrorCode.STALE_REVISION,
          detail: '版本已变化',
        });
      }
      return { status: IntentStatus.PUBLISHED };
    });

    const getTaskSpy = vi.spyOn(fake.client, 'getTask');

    render(
      <QueryClientProvider client={queryClient}>
        <ActivityProvider
          transport={transport.transport}
          client={fake.client}
          queryClient={queryClient}
          taskCache={taskCache}
        >
          <ReviewPanel
            client={fake.client}
            taskCache={taskCache}
            detail={detail}
            canVerify
          />
        </ActivityProvider>
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole('button', { name: '批准并写入' }));
    await user.click(screen.getByRole('button', { name: '确认写入' }));

    expect(await screen.findByRole('alert')).toBeTruthy();
    await waitFor(() => {
      expect(getTaskSpy).toHaveBeenCalled();
    });

    await user.click(screen.getByRole('button', { name: '批准并写入' }));
    await user.click(screen.getByRole('button', { name: '确认写入' }));

    await waitFor(() => {
      expect(requestIds).toHaveLength(2);
    });
    expect(requestIds[0]).toBe(requestIds[1]);
  });

  it('supports explicit manual-review delivery when no verifier is configured', async () => {
    const user = userEvent.setup();
    const queryClient = createWorkbenchQueryClient();
    const taskCache = new TaskCacheCoordinator();
    const transport = createFakeActivityTransport();
    const detail = makeTaskDetail({
      deliveryReadiness: {
        ready: false,
        reasons: [DeliveryReadinessReason.VERIFICATION_NOT_CONFIGURED],
        candidateId: 'cand-1',
        revision: 2,
        reviewedCount: 1,
        reviewItemCount: 1,
        passedRequiredCheckCount: 0,
        requiredCheckCount: 0,
      },
    });
    const fake = createFakeHostClient({ tasks: { 'task-1': detail } });
    const approveSpy = vi
      .fn()
      .mockResolvedValue({ status: IntentStatus.PUBLISHED });
    fake.override('approve', approveSpy);

    render(
      <QueryClientProvider client={queryClient}>
        <ActivityProvider
          transport={transport.transport}
          client={fake.client}
          queryClient={queryClient}
          taskCache={taskCache}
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

    const approveBtn = screen.getByRole('button', {
      name: '批准并写入',
    }) as HTMLButtonElement;
    expect(approveBtn.disabled).toBe(true);

    await user.click(screen.getByRole('checkbox'));
    expect(approveBtn.disabled).toBe(false);

    await user.click(approveBtn);
    await user.click(screen.getByRole('button', { name: '确认写入' }));

    await waitFor(() => {
      expect(approveSpy).toHaveBeenCalledWith('task-1', 2, expect.any(String), {
        allowUnverified: true,
      });
    });
  });

  it('disables withdraw when directory write has started and keeps history read-only', async () => {
    const user = userEvent.setup();
    const queryClient = createWorkbenchQueryClient();
    const taskCache = new TaskCacheCoordinator();
    const transport = createFakeActivityTransport();
    const detail = makeTaskDetail({
      delivery: {
        status: IntentStatus.PENDING,
        ref: null,
        commit: null,
        writeStarted: true,
      },
      deliveryReadiness: {
        ready: false,
        reasons: [
          DeliveryReadinessReason.DELIVERY_PENDING,
          DeliveryReadinessReason.DIRECTORY_WRITE_STARTED,
        ],
        candidateId: 'cand-1',
        revision: 2,
        reviewedCount: 1,
        reviewItemCount: 1,
        passedRequiredCheckCount: 1,
        requiredCheckCount: 1,
      },
    });
    const fake = createFakeHostClient({ tasks: { 'task-1': detail } });
    fake.override('getHistory', async () => [
      {
        taskId: 'task-1',
        candidateId: 'cand-old',
        revision: 1,
        tree: '2222222222222222222222222222222222222222',
        reviewItemIds: [],
        reviewedItemIds: [],
        policyId: 'policy-1',
        requiredCheckIds: [],
        verification: null,
        unresolvedConflict: false,
      } as never,
    ]);
    fake.override('getHistoricalDiff', async () => '+old diff line');

    render(
      <QueryClientProvider client={queryClient}>
        <ActivityProvider
          transport={transport.transport}
          client={fake.client}
          queryClient={queryClient}
          taskCache={taskCache}
        >
          <ReviewPanel
            client={fake.client}
            taskCache={taskCache}
            detail={detail}
            canVerify
          />
        </ActivityProvider>
      </QueryClientProvider>,
    );

    expect(
      (
        screen.getByRole('button', {
          name: '继续完成写入',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    expect(
      (screen.getByRole('button', { name: '撤回待交付' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    await user.click(await screen.findByRole('button', { name: /cand-old/ }));
    expect(await screen.findByText('+old diff line')).toBeTruthy();
  });
});
