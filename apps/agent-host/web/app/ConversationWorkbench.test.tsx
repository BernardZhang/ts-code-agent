// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import {
  CONVERSATION_CONTRACT_VERSION,
  ExecutionMode,
  FrameKind,
  TurnIntent,
  TurnItemKind,
  TurnItemStatus,
  TurnStatus,
  WorkspaceMode,
  type ConversationSnapshot,
} from '../../src/ui-contract.js';
import type { ConversationClient } from '../api/conversation-client.js';
import { createFakeHostClient } from '../api/fake-host-client.js';
import { REFERENCE_DRAG_MIME } from '../lib/drag-reference.js';
import { ConversationWorkbench, WorkbenchProvider } from './index.js';
import { WorkbenchAmbientState } from './workbench-ambient.js';

afterEach(() => {
  cleanup();
  history.replaceState(null, '', '/');
  delete document.documentElement.dataset.theme;
});

describe('ConversationWorkbench integration', () => {
  it('creates a conversation with selected model and renders streamed turn messages without inline styles', async () => {
    const user = userEvent.setup();
    const convId = '11111111-1111-4111-8111-111111111111';
    const turnId = '22222222-2222-4222-8222-222222222222';
    const streamId = '33333333-3333-4333-8333-333333333333';
    const hostId = '44444444-4444-4444-8444-444444444444';

    const fakeHost = createFakeHostClient({
      overview: {
        taskIds: [],
        tasks: [],
        canStart: true,
        canVerify: true,
        workspace: { mode: WorkspaceMode.DIRECTORY, path: '/work/demo' },
        workspaceIdentity: 'ws-demo-1',
        workspaceUnavailable: false,
      },
      models: { models: ['qwen3:8b'], defaultModel: 'qwen3:8b' },
    });

    const snapshot: ConversationSnapshot = {
      version: CONVERSATION_CONTRACT_VERSION,
      hostId,
      streamId,
      seq: 1,
      conversation: {
        conversationId: convId,
        projectId: null,
        title: '检查 README',
        executionMode: ExecutionMode.ISOLATED_REVIEW,
        configRevision: 0,
        workspaceIdentity: 'ws-demo-1',
        updatedAt: 2,
        current: null,
        active: null,
        writable: true,
      },
      turns: [
        {
          turnId,
          ordinal: 1,
          requestId: '77777777-7777-4777-8777-777777777777',
          intent: TurnIntent.AUTO,
          status: TurnStatus.COMPLETED,
          binding: null,
          model: 'qwen3:8b',
          startedAt: 1,
          finishedAt: 2,
          sourceItemId: null,
          items: [
            {
              itemId: '55555555-5555-4555-8555-555555555555',
              ordinal: 1,
              kind: TurnItemKind.USER,
              status: TurnItemStatus.SUCCEEDED,
              data: { text: '检查 README', references: ['README.md'] },
            },
            {
              itemId: '66666666-6666-4666-8666-666666666666',
              ordinal: 2,
              kind: TurnItemKind.ASSISTANT,
              status: TurnItemStatus.SUCCEEDED,
              data: {
                runId: turnId,
                step: 1,
                text: 'README 内容完整。\n\n```ts\nexport const ok = true;\n```',
                final: true,
                truncated: false,
                inputTokens: 120,
                outputTokens: 45,
              },
            },
          ],
        },
        {
          turnId: '88888888-8888-4888-8888-888888888888',
          ordinal: 2,
          requestId: '99999999-9999-4999-8999-999999999999',
          intent: TurnIntent.AUTO,
          status: TurnStatus.COMPLETED,
          binding: null,
          model: 'qwen3:8b',
          startedAt: 3,
          finishedAt: 4,
          sourceItemId: null,
          items: [
            {
              itemId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
              ordinal: 1,
              kind: TurnItemKind.USER,
              status: TurnItemStatus.SUCCEEDED,
              data: { text: '开始执行', references: [] },
            },
            {
              itemId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
              ordinal: 2,
              kind: TurnItemKind.ASSISTANT,
              status: TurnItemStatus.SUCCEEDED,
              data: {
                runId: '88888888-8888-4888-8888-888888888888',
                step: 1,
                text: '已完成第二轮检查。',
                final: true,
                truncated: false,
                inputTokens: null,
                outputTokens: null,
              },
            },
          ],
        },
      ],
      nextBefore: null,
    };

    const startSpy = vi.fn().mockResolvedValue({
      conversationId: convId,
      turnId,
      ordinal: 1,
      status: TurnStatus.RUNNING,
      seq: 1,
    });

    const conversationClient: ConversationClient = {
      list: vi.fn().mockResolvedValue({ conversations: [], nextCursor: null }),
      create: vi.fn().mockResolvedValue(snapshot.conversation),
      get: vi.fn().mockResolvedValue(snapshot),
      start: startSpy,
      action: vi.fn(),
      cancel: vi.fn(),
      references: vi
        .fn()
        .mockResolvedValue({ paths: [], nextCursor: null, truncated: false }),
      validation: vi.fn().mockResolvedValue({ output: '' }),
      subscribeList: vi.fn().mockReturnValue(() => {}),
      subscribe: vi.fn((_id, _streamId, _afterSeq, receive) => {
        receive({
          version: CONVERSATION_CONTRACT_VERSION,
          kind: FrameKind.EVENTS,
          hostId,
          conversationId: convId,
          streamId,
          events: [],
        });
        return () => {};
      }),
    };

    const { container } = render(
      <WorkbenchProvider
        host={fakeHost.client}
        conversationClient={conversationClient}
        isDesktop={false}
      >
        <ConversationWorkbench />
      </WorkbenchProvider>,
    );

    await screen.findAllByText('/work/demo');

    const themeToggle = screen.getByRole('button', { name: '切换深色主题' });
    await user.click(themeToggle);
    expect(document.documentElement.dataset.theme).toBe('dark');
    await user.click(screen.getByRole('button', { name: '切换浅色主题' }));
    expect(document.documentElement.dataset.theme).toBe('light');

    await user.click(
      screen.getByRole('button', { name: '梳理当前仓库的目录结构与核心入口' }),
    );
    const textarea = screen.getByLabelText('消息');
    expect((textarea as HTMLTextAreaElement).value).toBe(
      '梳理当前仓库的目录结构与核心入口',
    );
    await user.clear(textarea);
    await user.type(textarea, '检查 README');
    await user.click(screen.getByRole('button', { name: '发送' }));

    await waitFor(() => {
      expect(startSpy).toHaveBeenCalledWith(
        convId,
        expect.objectContaining({
          text: '检查 README',
          model: 'qwen3:8b',
        }),
      );
    });

    expect(await screen.findByText('README 内容完整。')).toBeTruthy();
    expect(screen.getByRole('button', { name: '@README.md' })).toBeTruthy();
    const dropzone = container.querySelector('[data-composer-dropzone]');
    expect(dropzone).not.toBeNull();
    const dragData = {
      types: [REFERENCE_DRAG_MIME],
      getData: (type: string) =>
        type === REFERENCE_DRAG_MIME ? 'src/app.ts' : '',
    };
    fireEvent.dragOver(dropzone!, { dataTransfer: dragData });
    expect(dropzone?.getAttribute('data-drop-active')).toBe('true');
    fireEvent.drop(dropzone!, { dataTransfer: dragData });
    expect(dropzone?.getAttribute('data-drop-active')).toBe('false');
    expect(screen.getByText('@src/app.ts')).toBeTruthy();
    expect(screen.getByRole('button', { name: '复制代码' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: '复制回复' }).length).toBe(2);
    expect(screen.getByRole('heading', { name: '检查 README' })).toBeTruthy();
    expect(screen.getAllByText('审阅隔离')).toHaveLength(1);
    expect(
      screen.getByRole('navigation', { name: '对话内容导航' }),
    ).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '打开快捷命令面板' }));
    const paletteInput = screen.getByLabelText('搜索命令或会话');
    await user.type(paletteInput, '深色');
    await user.click(screen.getByRole('option', { name: /切换为深色主题/ }));
    expect(document.documentElement.dataset.theme).toBe('dark');

    await user.click(screen.getByRole('button', { name: '收起项目栏' }));
    await user.click(screen.getByRole('button', { name: '展开项目栏' }));
    await user.click(screen.getByRole('button', { name: '展开右侧面板' }));
    expect(
      screen.getByRole('tab', { name: '文件' }).getAttribute('aria-selected'),
    ).toBe('true');
    const readmeRefButton = screen.getByRole('button', { name: '@README.md' });
    await user.click(readmeRefButton);
    expect(
      screen
        .getByRole('tab', { name: 'README.md' })
        .getAttribute('aria-selected'),
    ).toBe('true');
    expect(readmeRefButton.getAttribute('data-evidence-active')).toBe('true');
    expect(container.querySelector('[data-spotlight="active"]')).not.toBeNull();
    expect(screen.getAllByRole('tablist')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: '收起文件树' }));
    expect(screen.queryByRole('tree')).toBeNull();
    await user.click(screen.getByRole('tab', { name: '变更' }));
    expect(readmeRefButton.getAttribute('data-evidence-active')).toBeNull();
    await user.click(screen.getByRole('button', { name: '收起右侧面板' }));
    await user.click(screen.getByRole('button', { name: '展开右侧面板' }));
    expect(
      screen.getByRole('tab', { name: '变更' }).getAttribute('aria-selected'),
    ).toBe('true');
    await user.click(screen.getByRole('tab', { name: 'README.md' }));
    await user.click(screen.getByRole('button', { name: '关闭 README.md' }));
    expect(
      screen.getByRole('tab', { name: '文件' }).getAttribute('aria-selected'),
    ).toBe('true');
    expect(screen.getByRole('button', { name: '收起文件树' })).toBeTruthy();
    expect(
      screen.queryByRole('navigation', { name: '对话内容导航' }),
    ).toBeNull();
    await user.click(screen.getByRole('button', { name: '切换宽屏检查器' }));
    expect(screen.getByRole('button', { name: '最大化检查器' })).toBeTruthy();
    const ambientRibbon = container.querySelector('.workbench-ambient-ribbon');
    expect(ambientRibbon?.getAttribute('data-ambient-state')).toBe(
      WorkbenchAmbientState.IDLE,
    );
    expect(container.querySelectorAll('[style]').length).toBe(0);
  });

  it('reflects running turn status on the ambient ribbon and resets to idle when navigating away', async () => {
    const user = userEvent.setup();
    const convId = '11111111-1111-4111-8111-111111111112';
    const turnId = '22222222-2222-4222-8222-222222222223';
    const streamId = '33333333-3333-4333-8333-333333333334';
    const hostId = '44444444-4444-4444-8444-444444444445';

    const fakeHost = createFakeHostClient({
      overview: {
        taskIds: [],
        tasks: [],
        canStart: true,
        canVerify: true,
        workspace: { mode: WorkspaceMode.DIRECTORY, path: '/work/demo' },
        workspaceIdentity: 'ws-demo-1',
        workspaceUnavailable: false,
      },
      models: { models: ['qwen3:8b'], defaultModel: 'qwen3:8b' },
    });

    const runningSnapshot: ConversationSnapshot = {
      version: CONVERSATION_CONTRACT_VERSION,
      hostId,
      streamId,
      seq: 1,
      conversation: {
        conversationId: convId,
        projectId: null,
        title: '执行测试',
        executionMode: ExecutionMode.ISOLATED_REVIEW,
        configRevision: 0,
        workspaceIdentity: 'ws-demo-1',
        updatedAt: 2,
        current: null,
        active: { turnId, status: TurnStatus.RUNNING },
        writable: true,
      },
      turns: [],
      nextBefore: null,
    };

    const conversationClient: ConversationClient = {
      list: vi.fn().mockResolvedValue({
        conversations: [runningSnapshot.conversation],
        nextCursor: null,
      }),
      create: vi.fn().mockResolvedValue(runningSnapshot.conversation),
      get: vi.fn().mockResolvedValue(runningSnapshot),
      start: vi.fn(),
      action: vi.fn(),
      cancel: vi.fn(),
      references: vi
        .fn()
        .mockResolvedValue({ paths: [], nextCursor: null, truncated: false }),
      validation: vi.fn().mockResolvedValue({ output: '' }),
      subscribeList: vi.fn().mockReturnValue(() => {}),
      subscribe: vi.fn((_id, _streamId, _afterSeq, receive) => {
        receive({
          version: CONVERSATION_CONTRACT_VERSION,
          kind: FrameKind.EVENTS,
          hostId,
          conversationId: convId,
          streamId,
          events: [],
        });
        return () => {};
      }),
    };

    history.replaceState(null, '', `?conversation=${convId}`);
    const { container } = render(
      <WorkbenchProvider
        host={fakeHost.client}
        conversationClient={conversationClient}
        isDesktop={false}
      >
        <ConversationWorkbench />
      </WorkbenchProvider>,
    );

    const ribbon = container.querySelector('.workbench-ambient-ribbon');
    await waitFor(() => {
      expect(ribbon?.getAttribute('data-ambient-state')).toBe(
        WorkbenchAmbientState.RUNNING,
      );
    });

    await user.click(screen.getByRole('button', { name: '新建会话' }));
    await waitFor(() => {
      expect(ribbon?.getAttribute('data-ambient-state')).toBe(
        WorkbenchAmbientState.IDLE,
      );
    });
    expect(container.querySelectorAll('[style]').length).toBe(0);
  });

  it('shows AGENT_UI_WORKSPACE startup guidance on web when no workspace is configured', async () => {
    const fakeHost = createFakeHostClient({
      overview: {
        taskIds: [],
        tasks: [],
        canStart: false,
        canVerify: false,
        workspace: null,
        workspaceIdentity: null,
        workspaceUnavailable: false,
      },
      models: { models: ['qwen3:8b'], defaultModel: 'qwen3:8b' },
    });

    const conversationClient: ConversationClient = {
      list: vi.fn().mockResolvedValue({ conversations: [], nextCursor: null }),
      create: vi.fn(),
      get: vi.fn(),
      start: vi.fn(),
      action: vi.fn(),
      cancel: vi.fn(),
      references: vi
        .fn()
        .mockResolvedValue({ paths: [], nextCursor: null, truncated: false }),
      validation: vi.fn().mockResolvedValue({ output: '' }),
      subscribeList: vi.fn().mockReturnValue(() => {}),
      subscribe: vi.fn().mockReturnValue(() => {}),
    };

    const { container } = render(
      <WorkbenchProvider
        host={fakeHost.client}
        conversationClient={conversationClient}
        isDesktop={false}
      >
        <ConversationWorkbench />
      </WorkbenchProvider>,
    );

    expect(
      await screen.findByText(
        /AGENT_UI_WORKSPACE=\/path\/to\/repo pnpm agent-ui:web/,
      ),
    ).toBeTruthy();
    expect(
      (screen.getByLabelText('消息') as HTMLTextAreaElement).disabled,
    ).toBe(true);
    expect(container.querySelectorAll('[style]').length).toBe(0);
  });
});
