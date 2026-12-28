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
  ApprovalMode,
  ExecutionMode,
  HostErrorCode,
} from '../../../src/ui-contract.js';
import {
  createWorkbenchQueryClient,
  HostRequestError,
} from '../../api/index.js';
import { createFakeHostClient } from '../../api/fake-host-client.js';
import {
  createApprovalPolicyStore,
  createModelPreferenceStore,
} from '../../stores/index.js';
import { ModelSelector } from '../models/index.js';
import {
  ApprovalModeSelector,
  ComposerMenuItemId,
  ComposerPlusMenu,
  ConversationMap,
  TurnSemantic,
} from './index.js';
import {
  ComposerMenuActionKind,
  applyComposerMenuAction,
} from './ComposerPlusMenu.js';
import {
  buildLogFrequencyBands,
  computeBandEnergies,
  quantizeEnergyLevel,
  smoothAttackRelease,
} from './use-audio-spectrum.js';

afterEach(() => {
  cleanup();
});

describe('ConversationMap and ModelSelector features', () => {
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

    const firstTickBtn = screen.getByRole('button', { name: /第一轮问题/ });
    const secondTickBtn = screen.getByRole('button', { name: /第二轮问题/ });
    // Default state: uniform short bars (w-2.5)
    expect(firstTickBtn.querySelector('span')?.className).toContain('w-2.5');
    expect(secondTickBtn.querySelector('span')?.className).toContain('w-2.5');

    const nav = screen.getByRole('navigation', { name: '对话内容导航' });
    expect(screen.queryByRole('region', { name: '对话导航预览' })).toBeNull();
    fireEvent.mouseEnter(nav);
    const preview = screen.getByRole('region', { name: '对话导航预览' });
    expect(preview.textContent).toContain('第二轮问题');
    expect(preview.textContent).toContain('追加的流式内容');

    fireEvent.mouseEnter(firstTickBtn);
    // Hover state: stepped wave lengths (hovered = w-6, neighbor = w-4)
    expect(firstTickBtn.querySelector('span')?.className).toContain('w-6');
    expect(secondTickBtn.querySelector('span')?.className).toContain('w-4');
    expect(preview.textContent).toContain('第一轮问题');
    expect(preview.textContent).toContain('第一轮回复');

    const bookmarkBtn = screen.getByRole('button', { name: '收藏此轮对话' });
    fireEvent.click(bookmarkBtn);
    expect(
      screen.getByRole('button', { name: '取消收藏此轮对话' }),
    ).toBeTruthy();

    fireEvent.mouseLeave(nav);
    expect(screen.queryByRole('region', { name: '对话导航预览' })).toBeNull();
  });

  it('computes log frequency bands, asymmetric attack/release smoothing, and 16-level quantization', () => {
    const bands = buildLogFrequencyBands(7, 40, 5120);
    expect(bands).toHaveLength(7);
    expect(Math.round(bands[0]!.lowHz)).toBe(40);
    expect(Math.round(bands[0]!.highHz)).toBe(80);
    expect(Math.round(bands[6]!.highHz)).toBe(5120);

    const bins = new Uint8Array(1024);
    bins[2] = 255;
    bins[3] = 255; // ~46.8–70.3 Hz (band 0)
    const energies = computeBandEnergies(bins, 48000, 2048, bands);
    expect(energies[0]!).toBeGreaterThan(0.5);
    expect(energies[6]!).toBe(0);

    const attacked = smoothAttackRelease(0, 1);
    const released = smoothAttackRelease(1, 0);
    expect(attacked).toBeCloseTo(0.65, 2);
    expect(released).toBeCloseTo(0.88, 2);

    expect(quantizeEnergyLevel(0)).toBe(0);
    expect(quantizeEnergyLevel(1)).toBe(15);
  });

  it('ComposerPlusMenu opens menu and applies @, /goal, and /plan actions without inline styles', async () => {
    const user = userEvent.setup();
    const selectedIds: ComposerMenuItemId[] = [];
    const { container } = render(
      <ComposerPlusMenu
        onSelect={(item) => {
          selectedIds.push(item.id);
        }}
      />,
    );

    await user.click(screen.getByRole('button', { name: '添加文件及更多' }));
    expect(screen.getByRole('menu', { name: '添加文件及更多' })).toBeTruthy();
    expect(container.querySelectorAll('[style]')).toHaveLength(0);

    await user.click(screen.getByRole('menuitem', { name: /引用文件/ }));
    expect(selectedIds).toEqual([ComposerMenuItemId.REFERENCE_FILE]);

    await user.click(screen.getByRole('button', { name: '添加文件及更多' }));
    await user.click(screen.getByRole('menuitem', { name: /目标/ }));
    expect(selectedIds).toEqual([
      ComposerMenuItemId.REFERENCE_FILE,
      ComposerMenuItemId.GOAL,
    ]);

    expect(
      applyComposerMenuAction('检查代码', {
        kind: ComposerMenuActionKind.APPEND_TOKEN,
        token: '@',
      }),
    ).toBe('检查代码 @');
    expect(
      applyComposerMenuAction('修复构建', {
        kind: ComposerMenuActionKind.PREPEND_PREFIX,
        token: '/plan ',
      }),
    ).toBe('/plan 修复构建');
  });

  it('ApprovalModeSelector switches modes, confirms FULL_ACCESS, configures custom rules, and shows boundary', async () => {
    const user = userEvent.setup();
    const store = createApprovalPolicyStore({ storage: null });
    const { container } = render(
      <ApprovalModeSelector
        store={store}
        executionMode={ExecutionMode.ISOLATED_REVIEW}
      />,
    );

    await user.click(
      screen.getByRole('button', { name: /审批权限：手动审批/ }),
    );
    expect(screen.getByText(/隔离审阅模式/)).toBeTruthy();
    expect(container.querySelectorAll('[style]')).toHaveLength(0);

    // Switching to FULL_ACCESS requires secondary confirmation.
    await user.click(screen.getByRole('button', { name: /完全访问/ }));
    expect(store.getState().mode).toBe(ApprovalMode.MANUAL);
    await user.click(screen.getByRole('button', { name: '确认开启' }));
    expect(store.getState().mode).toBe(ApprovalMode.FULL_ACCESS);

    // Reopen and switch to CUSTOM to add a custom rule.
    await user.click(
      screen.getByRole('button', { name: /审批权限：完全访问/ }),
    );
    await user.click(screen.getByRole('button', { name: /自定义/ }));
    expect(store.getState().mode).toBe(ApprovalMode.CUSTOM);

    await user.type(screen.getByLabelText('自定义命令前缀'), 'pnpm build');
    await user.click(screen.getByRole('button', { name: '添加自定义规则' }));
    expect(
      store
        .getState()
        .rules.some(
          (rule) =>
            Array.isArray(rule.pattern) &&
            rule.pattern.join(' ') === 'pnpm build',
        ),
    ).toBe(true);
  });

  it('ConversationMap 2.0 reads data-turn-semantic and reflects semantic spectrum ticks and preview badge', async () => {
    const user = userEvent.setup();

    function SemanticMapHarness() {
      const scrollerRef = useRef<HTMLDivElement>(null);
      const threadRef = useRef<HTMLDivElement>(null);
      return (
        <div className="flex">
          <ConversationMap
            scope="semantic-conv"
            visible
            scrollerRef={scrollerRef}
            threadRef={threadRef}
          />
          <div ref={scrollerRef}>
            <div ref={threadRef}>
              <div data-turn-semantic={TurnSemantic.CHANGE}>
                <div data-message-role="user">修改登录模块</div>
                <div data-message-role="assistant">已生成补丁</div>
              </div>
              <div data-turn-semantic={TurnSemantic.ALERT}>
                <div data-message-role="user">运行测试</div>
                <div data-message-role="assistant">需要授权</div>
              </div>
            </div>
          </div>
        </div>
      );
    }

    const { container } = render(<SemanticMapHarness />);
    await waitFor(() => {
      expect(container.querySelectorAll('.map-bar-tick')).toHaveLength(2);
    });

    const ticks = container.querySelectorAll('.map-bar-tick');
    expect(ticks[0]?.getAttribute('data-turn-semantic')).toBe(
      TurnSemantic.CHANGE,
    );
    expect(ticks[1]?.getAttribute('data-turn-semantic')).toBe(
      TurnSemantic.ALERT,
    );

    await user.hover(screen.getByRole('button', { name: /修改登录模块/ }));
    expect(screen.getByText('含变更')).toBeTruthy();
    expect(container.querySelectorAll('[style]')).toHaveLength(0);
  });
});
