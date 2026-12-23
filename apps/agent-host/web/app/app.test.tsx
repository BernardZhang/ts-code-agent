// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import {
  CandidateCommandKind,
  ChangeKind,
  DeliveryReadinessReason,
  IntentStatus,
  WorkspaceEntryKind,
  WorkspaceMode,
} from '../../src/ui-contract.js';
import {
  createFakeActivityTransport,
  createFakeHostClient,
} from '../api/fake-host-client.js';
import { App, AppProviders } from './index.js';

afterEach(() => {
  cleanup();
});

describe('P10 Workbench App integration', () => {
  it('runs full draft -> candidate -> explorer -> review -> approve smoke flow without inline styles', async () => {
    const user = userEvent.setup();
    const transport = createFakeActivityTransport();
    const fake = createFakeHostClient({
      overview: {
        taskIds: [],
        tasks: [],
        canStart: true,
        canVerify: true,
        workspace: { mode: WorkspaceMode.DIRECTORY, path: '/work/demo' },
        workspaceUnavailable: false,
      },
      models: { models: ['qwen3:8b'], defaultModel: 'qwen3:8b' },
    });

    const createdDetail = {
      taskId: 'task-smoke-1',
      goal: '重构客户端入口',
      parent: '0000000000000000000000000000000000000000',
      workspace: { mode: WorkspaceMode.DIRECTORY, path: '/work/demo' },
      feedback: [],
      snapshot: {
        taskId: 'task-smoke-1',
        candidateId: 'cand-smoke-1',
        revision: 1,
        tree: '1111111111111111111111111111111111111111',
        reviewItemIds: ['src/app.ts'],
        reviewedItemIds: ['src/app.ts'],
        policyId: 'policy-1',
        requiredCheckIds: ['typecheck'],
        verification: null,
        unresolvedConflict: false,
      } as never,
      delivery: null,
      currentPolicyId: 'policy-1',
      deliveryReadiness: {
        ready: true,
        reasons: [DeliveryReadinessReason.READY],
        candidateId: 'cand-smoke-1',
        revision: 1,
        reviewedCount: 1,
        reviewItemCount: 1,
        passedRequiredCheckCount: 1,
        requiredCheckCount: 1,
      },
    };

    fake.override('createTask', async () => {
      fake.setTask(createdDetail);
      fake.setOverview({
        taskIds: ['task-smoke-1'],
        tasks: [{ taskId: 'task-smoke-1', goal: '重构客户端入口' }],
        canStart: true,
        canVerify: true,
        workspace: { mode: WorkspaceMode.DIRECTORY, path: '/work/demo' },
        workspaceUnavailable: false,
      });
      return {
        kind: CandidateCommandKind.CANDIDATE,
        taskId: 'task-smoke-1',
        candidateId: 'cand-smoke-1',
      };
    });

    fake.override('getWorkspaceFiles', async () => ({
      root: '/work/demo',
      partial: false,
      entries: [{ path: 'src/app.ts', kind: WorkspaceEntryKind.FILE }],
    }));

    fake.override('getCandidateFiles', async () => ({
      candidateId: 'cand-smoke-1',
      patch: 'diff --git a/src/app.ts b/src/app.ts\n+export const app = 1;\n',
      files: [
        { path: 'src/app.ts', kind: ChangeKind.MODIFY, start: 0, end: 60 },
      ],
    }));

    fake.override('getPreview', async () => ({
      path: 'src/app.ts',
      size: 21,
      text: 'export const app = 1;',
      binary: false,
      truncated: false,
    }));

    fake.override('approve', async () => ({
      status: IntentStatus.PUBLISHED,
    }));

    const { container } = render(
      <AppProviders
        client={fake.client}
        activityTransport={transport.transport}
        isDesktop={false}
      >
        <App />
      </AppProviders>,
    );

    await screen.findByText('/work/demo');
    const input = await screen.findByLabelText('任务输入');
    await user.type(input, '重构客户端入口');
    await user.click(screen.getByRole('button', { name: '发送' }));

    expect(
      (await screen.findAllByText('重构客户端入口')).length,
    ).toBeGreaterThan(0);

    await user.click(screen.getByRole('button', { name: '文件与差异' }));
    expect(screen.getByLabelText('任务输入')).toBeTruthy();
    await user.click(await screen.findByRole('treeitem', { name: /src/ }));
    expect(
      await screen.findByRole('treeitem', { name: /app\.ts/ }),
    ).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '项目栏' }));
    expect(screen.queryByLabelText('项目与任务导航')).toBeNull();
    await user.click(screen.getByRole('button', { name: '项目栏' }));
    expect(screen.getByLabelText('项目与任务导航')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '审阅与交付' }));
    await user.click(await screen.findByRole('button', { name: '批准并写入' }));
    await user.click(screen.getByRole('button', { name: '确认写入' }));

    await waitFor(() => {
      expect(fake.calls.some((call) => call.method === 'approve')).toBe(true);
    });

    expect(container.querySelectorAll('[style]').length).toBe(0);
  });
});
