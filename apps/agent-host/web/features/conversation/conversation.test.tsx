// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { useRef } from 'react';
import {
  ActivityStatus,
  CandidateCommandKind,
  HostErrorCode,
  WorkspaceMode,
} from '../../../src/ui-contract.js';
import {
  createWorkbenchQueryClient,
  HostRequestError,
  TaskCacheCoordinator,
} from '../../api/index.js';
import {
  createDeferred,
  createFakeActivityTransport,
  createFakeHostClient,
} from '../../api/fake-host-client.js';
import {
  createConversationStore,
  createModelPreferenceStore,
  createNavigationStore,
  ScopeKind,
  scopeKey,
} from '../../stores/index.js';
import { ActivityProvider } from '../activity/index.js';
import { ModelSelector } from '../models/index.js';
import { ConversationMap, ConversationPanel } from './index.js';

afterEach(() => {
  cleanup();
});

describe('P7 Conversation and Models features', () => {
  it('ModelSelector reconciles catalog, distinguishes missing models vs load error', async () => {
    const queryClient = createWorkbenchQueryClient();
    const modelStore = createModelPreferenceStore('stale-model');
    const fake = createFakeHostClient({
      models: { models: ['qwen3:8b', 'qwen2.5:14b'], defaultModel: 'qwen3:8b' },
    });

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <ModelSelector client={fake.client} modelStore={modelStore} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(modelStore.getState().selectedModel).toBe('qwen3:8b');
    });

    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText('模型'), 'qwen2.5:14b');
    expect(modelStore.getState().selectedModel).toBe('qwen2.5:14b');

    const emptyQueryClient = createWorkbenchQueryClient();
    const emptyFake = createFakeHostClient({
      models: { models: [], defaultModel: '' },
    });
    rerender(
      <QueryClientProvider key="empty" client={emptyQueryClient}>
        <ModelSelector client={emptyFake.client} modelStore={modelStore} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText(/未发现可用模型/)).toBeTruthy();

    const failQueryClient = createWorkbenchQueryClient();
    const failFake = createFakeHostClient();
    failFake.override('getModels', async () => {
      throw new HostRequestError({
        status: 400,
        code: HostErrorCode.HOST_ERROR,
      });
    });
    rerender(
      <QueryClientProvider key="fail" client={failQueryClient}>
        <ModelSelector client={failFake.client} modelStore={modelStore} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText(/模型列表加载失败/)).toBeTruthy();
  });

  it('handles 200 reply vs 201 candidate, draft promotion, streaming, cancel, and failure retry', async () => {
    const user = userEvent.setup();
    const queryClient = createWorkbenchQueryClient();
    const taskCache = new TaskCacheCoordinator();
    const navigationStore = createNavigationStore('draft-a');
    const conversationStore = createConversationStore();
    const modelStore = createModelPreferenceStore('qwen3:8b');
    const transport = createFakeActivityTransport();
    const fake = createFakeHostClient({
      models: { models: ['qwen3:8b'], defaultModel: 'qwen3:8b' },
    });

    const deferredReply = createDeferred<{
      kind: CandidateCommandKind.REPLY;
      reply: string;
    }>();
    let callCount = 0;
    fake.override('createTask', async (input) => {
      callCount += 1;
      if (callCount === 1) {
        transport.emitSnapshot({
          hostId: '00000000-0000-4000-8000-000000000001',
          seq: 1,
          active: [
            {
              id: '00000000-0000-4000-8000-000000000099',
              label: '分析仓库',
              status: ActivityStatus.RUNNING,
              startedAt: 1,
              ...(input.runRequestId ? { requestId: input.runRequestId } : {}),
              reply: '流式回复片段',
            },
          ],
          events: [],
        });
        return deferredReply.promise;
      }
      if (callCount === 2) {
        throw new HostRequestError({
          status: 500,
          code: HostErrorCode.HOST_ERROR,
          detail: '模型超时',
        });
      }
      return {
        kind: CandidateCommandKind.CANDIDATE,
        taskId: 'task-created-1',
        candidateId: 'cand-1',
        revision: 1,
      };
    });

    fake.setTask({
      taskId: 'task-created-1',
      goal: '创建候选',
      parent: '0000000000000000000000000000000000000000',
      workspace: { mode: WorkspaceMode.DIRECTORY, path: '/workspace' },
      feedback: [],
      snapshot: {
        taskId: 'task-created-1',
        goal: '创建候选',
        revision: 1,
        candidateId: 'cand-1',
        reviewItems: [],
        reviews: [],
        verification: null,
        policy: null,
        delivery: null,
      } as never,
      delivery: null,
      currentPolicyId: null,
    });

    render(
      <QueryClientProvider client={queryClient}>
        <ActivityProvider
          transport={transport.transport}
          client={fake.client}
          queryClient={queryClient}
          taskCache={taskCache}
        >
          <ConversationPanel
            client={fake.client}
            taskCache={taskCache}
            navigationStore={navigationStore}
            conversationStore={conversationStore}
            modelStore={modelStore}
            canStart
          />
        </ActivityProvider>
      </QueryClientProvider>,
    );

    const input = screen.getByLabelText('任务输入');
    await user.type(input, '介绍一下目录');
    await user.click(screen.getByRole('button', { name: '发送' }));

    expect(await screen.findByText('流式回复片段')).toBeTruthy();

    deferredReply.resolve({
      kind: CandidateCommandKind.REPLY,
      reply: '这是纯文本回答',
    });

    expect(await screen.findByText('这是纯文本回答')).toBeTruthy();
    expect(navigationStore.getState().location.kind).toBe(ScopeKind.DRAFT);

    await user.type(input, '创建候选');
    await user.click(screen.getByRole('button', { name: '发送' }));

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect((input as HTMLTextAreaElement).value).toBe('创建候选');

    await user.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => {
      expect(navigationStore.getState().location).toEqual({
        kind: ScopeKind.TASK,
        projectId: null,
        taskId: 'task-created-1',
      });
    });

    expect(
      conversationStore.getState().byScope[
        scopeKey({ kind: ScopeKind.DRAFT, projectId: null, draftId: 'draft-a' })
      ],
    ).toBeUndefined();
  });

  it('ConversationMap separates content rebuild from pure scroll without rescanning DOM on scroll', async () => {
    const onIndexRebuild = vi.fn();
    let renderCount = 0;

    function MapHarness({ items }: { items: string[] }) {
      renderCount += 1;
      const scrollerRef = useRef<HTMLDivElement | null>(null);
      const threadRef = useRef<HTMLDivElement | null>(null);
      return (
        <div>
          <div ref={scrollerRef} data-testid="scroller">
            <div ref={threadRef}>
              {items.map((text, idx) => (
                <article
                  key={idx}
                  data-message-role={idx % 2 === 0 ? 'user' : 'assistant'}
                >
                  {text}
                </article>
              ))}
            </div>
          </div>
          <ConversationMap
            scrollerRef={scrollerRef}
            threadRef={threadRef}
            scope="draft:1"
            visible
            onIndexRebuild={onIndexRebuild}
          />
        </div>
      );
    }

    const { rerender } = render(
      <MapHarness items={['第一轮问题', '第一轮回复', '第二轮问题']} />,
    );

    const scroller = screen.getByTestId('scroller');
    Object.defineProperty(scroller, 'clientHeight', {
      configurable: true,
      value: 200,
    });
    Object.defineProperty(scroller, 'scrollHeight', {
      configurable: true,
      value: 900,
    });

    const initialRebuilds = onIndexRebuild.mock.calls.length;
    const initialRenders = renderCount;

    for (let pos = 10; pos <= 60; pos += 10) {
      scroller.scrollTop = pos;
      fireEvent.scroll(scroller);
    }

    expect(onIndexRebuild.mock.calls.length).toBe(initialRebuilds);
    expect(renderCount).toBe(initialRenders);

    rerender(
      <MapHarness
        items={['第一轮问题', '第一轮回复', '第二轮问题', '追加的流式内容']}
      />,
    );
    expect(
      await screen.findByRole('button', { name: /追加的流式内容/ }),
    ).toBeTruthy();
  });

  it('shows Stop button immediately after sending even before activity snapshot arrives', async () => {
    const user = userEvent.setup();
    const queryClient = createWorkbenchQueryClient();
    const taskCache = new TaskCacheCoordinator();
    const navigationStore = createNavigationStore('draft-stop');
    const conversationStore = createConversationStore();
    const modelStore = createModelPreferenceStore('qwen3:8b');
    const transport = createFakeActivityTransport();
    const fake = createFakeHostClient({
      models: { models: ['qwen3:8b'], defaultModel: 'qwen3:8b' },
    });

    const pending = createDeferred<{
      kind: CandidateCommandKind.REPLY;
      reply: string;
    }>();
    let capturedRequestId = '';
    fake.override('createTask', async (input) => {
      capturedRequestId = input.runRequestId ?? '';
      return pending.promise;
    });
    fake.override('getActivity', async () => ({
      hostId: '00000000-0000-4000-8000-000000000001',
      seq: 1,
      active: [
        {
          id: '00000000-0000-4000-8000-000000000088',
          label: '生成中',
          status: ActivityStatus.RUNNING,
          startedAt: 1,
          requestId: capturedRequestId,
        },
      ],
      events: [],
    }));
    const cancelSpy = vi.fn().mockResolvedValue(undefined);
    fake.override('cancelRun', cancelSpy);

    render(
      <QueryClientProvider client={queryClient}>
        <ActivityProvider
          transport={transport.transport}
          client={fake.client}
          queryClient={queryClient}
          taskCache={taskCache}
        >
          <ConversationPanel
            client={fake.client}
            taskCache={taskCache}
            navigationStore={navigationStore}
            conversationStore={conversationStore}
            modelStore={modelStore}
            canStart
          />
        </ActivityProvider>
      </QueryClientProvider>,
    );

    await user.type(screen.getByLabelText('任务输入'), '长耗时任务');
    await user.click(screen.getByRole('button', { name: '发送' }));

    const stopBtn = await screen.findByRole('button', { name: '停止' });
    await user.click(stopBtn);

    await waitFor(() => {
      expect(cancelSpy).toHaveBeenCalledWith(
        '00000000-0000-4000-8000-000000000088',
      );
    });
  });

  it('renders assistant candidate summary messages for task goal and revision feedback', () => {
    const queryClient = createWorkbenchQueryClient();
    const taskCache = new TaskCacheCoordinator();
    const navigationStore = createNavigationStore('draft-x');
    navigationStore.getState().openTask('task-cand-1', null);
    const conversationStore = createConversationStore();
    const modelStore = createModelPreferenceStore('qwen3:8b');
    const transport = createFakeActivityTransport();
    const fake = createFakeHostClient();

    render(
      <QueryClientProvider client={queryClient}>
        <ActivityProvider
          transport={transport.transport}
          client={fake.client}
          queryClient={queryClient}
          taskCache={taskCache}
        >
          <ConversationPanel
            client={fake.client}
            taskCache={taskCache}
            navigationStore={navigationStore}
            conversationStore={conversationStore}
            modelStore={modelStore}
            canStart
            taskDetail={{
              taskId: 'task-cand-1',
              goal: '开发坦克大战',
              parent: '0000000000000000000000000000000000000000',
              workspace: { mode: WorkspaceMode.DIRECTORY, path: '/demos' },
              feedback: [{ candidateId: 'cand-2', text: '加上计分板' }],
              snapshot: {
                taskId: 'task-cand-1',
                candidateId: 'cand-2',
                revision: 2,
                tree: '1111111111111111111111111111111111111111',
                reviewItemIds: ['index.html'],
                reviewedItemIds: [],
                policyId: 'p1',
                requiredCheckIds: [],
                verification: null,
                unresolvedConflict: false,
              } as never,
              delivery: null,
              currentPolicyId: null,
            }}
          />
        </ActivityProvider>
      </QueryClientProvider>,
    );

    expect(screen.getByText('已生成初始候选。')).toBeTruthy();
    expect(screen.getByText('已根据这条要求生成修订候选。')).toBeTruthy();
    expect(screen.getAllByText(/审阅 0 \/ 1/).length).toBeGreaterThan(0);
  });
});
