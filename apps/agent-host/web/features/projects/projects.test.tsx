// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import {
  createWorkbenchQueryClient,
  TaskCacheCoordinator,
} from '../../api/index.js';
import {
  createDeferred,
  createFakeHostClient,
} from '../../api/fake-host-client.js';
import {
  createConversationStore,
  createNavigationStore,
  ScopeKind,
  scopeKey,
} from '../../stores/index.js';
import {
  WorkspaceEntryKind,
  WorkspaceMode,
} from '../../../src/workspace-contract.js';
import { HostErrorCode } from '../../../src/ui-contract.js';
import { HostRequestError } from '../../api/host-error.js';
import { ProjectDialog, ProjectSidebar } from './index.js';
import { useTaskDetailQuery } from '../tasks/index.js';

afterEach(() => {
  cleanup();
});

describe('P6 Projects and Tasks navigation', () => {
  it('creates isolated drafts in two projects and switches without cross-talk', async () => {
    const user = userEvent.setup();
    const queryClient = createWorkbenchQueryClient();
    const navigationStore = createNavigationStore('draft-root');
    const conversationStore = createConversationStore();
    const fake = createFakeHostClient({
      projects: [
        {
          id: 'proj-a',
          name: 'Alpha',
          workspace: {
            mode: WorkspaceMode.DIRECTORY,
            path: '/work/alpha',
          },
        },
        {
          id: 'proj-b',
          name: 'Beta',
          workspace: {
            mode: WorkspaceMode.DIRECTORY,
            path: '/work/beta',
          },
        },
      ],
    });

    render(
      <QueryClientProvider client={queryClient}>
        <ProjectSidebar
          client={fake.client}
          navigationStore={navigationStore}
          conversationStore={conversationStore}
          onRequestCreateProject={() => {}}
        />
      </QueryClientProvider>,
    );

    await screen.findByText('Alpha');
    await screen.findByText('Beta');

    await user.click(screen.getByRole('button', { name: 'Alpha 新建草稿' }));
    const locA = navigationStore.getState().location;
    expect(locA.kind).toBe(ScopeKind.DRAFT);
    expect(locA.projectId).toBe('proj-a');
    conversationStore.getState().editInput(scopeKey(locA), 'Alpha prompt');

    await user.click(screen.getByRole('button', { name: 'Beta 新建草稿' }));
    const locB = navigationStore.getState().location;
    expect(locB.kind).toBe(ScopeKind.DRAFT);
    expect(locB.projectId).toBe('proj-b');
    conversationStore.getState().editInput(scopeKey(locB), 'Beta prompt');

    expect(conversationStore.getState().byScope[scopeKey(locA)]?.input).toBe(
      'Alpha prompt',
    );
    expect(conversationStore.getState().byScope[scopeKey(locB)]?.input).toBe(
      'Beta prompt',
    );

    await user.click(screen.getByRole('button', { name: '折叠 Alpha 对话' }));
    expect(screen.queryByText('Alpha prompt')).toBeNull();
    await user.click(screen.getByRole('button', { name: '展开 Alpha 对话' }));
    expect(screen.getByText('Alpha prompt')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '删除项目 Beta' }));
    await user.click(screen.getByRole('button', { name: '确认删除' }));
    await waitFor(() => {
      expect(screen.queryByText('Beta')).toBeNull();
    });
  });

  it('Desktop ProjectDialog cancel folder selection does not create a project, and failure preserves input', async () => {
    const user = userEvent.setup();
    const queryClient = createWorkbenchQueryClient();
    const fake = createFakeHostClient();
    let pickCalls = 0;
    fake.override('selectProjectFolder', async () => {
      pickCalls += 1;
      return pickCalls === 1 ? null : '/work/picked';
    });
    const createSpy = vi.fn().mockRejectedValueOnce(
      new HostRequestError({
        status: 400,
        code: HostErrorCode.INVALID_PROJECT,
        detail: '目录不可访问',
      }),
    );
    fake.override('createProject', createSpy);
    const onClose = vi.fn();

    render(
      <QueryClientProvider client={queryClient}>
        <ProjectDialog
          open
          onOpenChange={() => onClose()}
          client={fake.client}
          isDesktop
          workspace={null}
        />
      </QueryClientProvider>,
    );

    const nameInput = screen.getByLabelText('项目名称');
    await user.type(nameInput, 'DesktopApp');
    await user.click(screen.getByRole('button', { name: '选择本地文件夹' }));
    expect(pickCalls).toBe(1);
    expect(createSpy).not.toHaveBeenCalled();

    const submitBtn = screen.getByRole('button', { name: '创建项目' });
    expect((submitBtn as HTMLButtonElement).disabled).toBe(true);

    await user.click(screen.getByRole('button', { name: '选择本地文件夹' }));
    expect(await screen.findByText('/work/picked')).toBeTruthy();
    await user.click(submitBtn);

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect((nameInput as HTMLInputElement).value).toBe('DesktopApp');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Web ProjectDialog restricts selection to authorized workspace subfolders', async () => {
    const user = userEvent.setup();
    const queryClient = createWorkbenchQueryClient();
    const fake = createFakeHostClient();
    fake.override('getWorkspaceFiles', async () => ({
      root: '/work/root',
      partial: false,
      entries: [
        { path: 'packages/core', kind: WorkspaceEntryKind.DIRECTORY },
        { path: 'README.md', kind: WorkspaceEntryKind.FILE },
      ],
    }));
    const onCreated = vi.fn();

    render(
      <QueryClientProvider client={queryClient}>
        <ProjectDialog
          open
          onOpenChange={() => {}}
          client={fake.client}
          isDesktop={false}
          workspace={{
            mode: WorkspaceMode.DIRECTORY,
            path: '/work/root',
          }}
          onCreated={onCreated}
        />
      </QueryClientProvider>,
    );

    await screen.findByRole('option', { name: 'packages/core' });
    expect(screen.queryByRole('option', { name: 'README.md' })).toBeNull();

    await user.type(screen.getByLabelText('项目名称'), 'CoreSub');
    await user.selectOptions(
      screen.getByLabelText('项目文件夹'),
      'packages/core',
    );
    await user.click(screen.getByRole('button', { name: '创建项目' }));

    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'CoreSub' }),
      );
    });
  });

  it('switching from a slow task query to another task does not leak stale task detail', async () => {
    const queryClient = createWorkbenchQueryClient();
    const coordinator = new TaskCacheCoordinator();
    const slowGate = createDeferred<void>();

    const makeDetail = (taskId: string, goal: string) => ({
      taskId,
      goal,
      parent: '0000000000000000000000000000000000000000',
      workspace: {
        mode: WorkspaceMode.DIRECTORY,
        path: '/work',
      },
      feedback: [],
      snapshot: {
        taskId,
        goal,
        revision: 1,
        candidateId: `cand-${taskId}`,
        reviewItems: [],
        reviews: [],
        verification: null,
        policy: null,
        delivery: null,
      } as never,
      delivery: null,
      currentPolicyId: null,
    });

    const slowDetail = makeDetail('task-slow', 'Slow task goal');
    const fastDetail = makeDetail('task-fast', 'Fast task goal');
    const fake = createFakeHostClient();
    fake.override('getTask', async (taskId) => {
      if (taskId === 'task-slow') {
        await slowGate.promise;
        return slowDetail;
      }
      return fastDetail;
    });

    function TaskReader({ taskId }: { taskId: string }) {
      const query = useTaskDetailQuery(fake.client, coordinator, taskId);
      return <div>{query.data ? query.data.goal : 'loading'}</div>;
    }

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <TaskReader taskId="task-slow" />
      </QueryClientProvider>,
    );

    rerender(
      <QueryClientProvider client={queryClient}>
        <TaskReader taskId="task-fast" />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('Fast task goal')).toBeTruthy();

    slowGate.resolve();
    await waitFor(() => {
      expect(screen.getByText('Fast task goal')).toBeTruthy();
      expect(screen.queryByText('Slow task goal')).toBeNull();
    });
  });
});
