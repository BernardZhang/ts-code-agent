// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { useState } from 'react';
import {
  Badge,
  Button,
  Collapsible,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  ResizeDirection,
  ResizeHandle,
  Select,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from './ui/index.js';
import {
  CodeBlock,
  FileTree,
  FileTreeItem,
  Message,
  MessageRole,
  MessageScroller,
  PromptInput,
  TraceBlock,
} from './ai-elements/index.js';

afterEach(() => {
  cleanup();
});

function assertNoInlineStyles(container: HTMLElement): void {
  const styled = container.querySelectorAll('[style]');
  expect(styled.length).toBe(0);
}

describe('P1 UI primitives and AI elements (CSP-safe)', () => {
  it('Dialog opens, closes on Escape, restores focus, and emits no inline styles', async () => {
    const user = userEvent.setup();

    function DialogHarness() {
      const [open, setOpen] = useState(false);
      return (
        <div>
          <Button onClick={() => setOpen(true)}>打开对话框</Button>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent aria-label="测试对话框">
              <DialogHeader>
                <DialogTitle>创建项目</DialogTitle>
                <DialogDescription>输入项目路径</DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button variant="outline" onClick={() => setOpen(false)}>
                  取消
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      );
    }

    const { container } = render(<DialogHarness />);
    const trigger = screen.getByRole('button', { name: '打开对话框' });
    trigger.focus();
    await user.click(trigger);

    expect(screen.getByText('创建项目')).toBeTruthy();
    assertNoInlineStyles(container);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByText('创建项目')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('Select supports value changes without inline styles', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();

    const { container } = render(
      <Select
        aria-label="选择模型"
        value="qwen3:8b"
        onValueChange={onValueChange}
        options={[
          { value: 'qwen3:8b', label: 'qwen3:8b' },
          { value: 'qwen2.5-coder:7b', label: 'qwen2.5-coder:7b' },
        ]}
      />,
    );

    const select = screen.getByLabelText('选择模型');
    await user.selectOptions(select, 'qwen2.5-coder:7b');
    expect(onValueChange).toHaveBeenCalledWith('qwen2.5-coder:7b');
    assertNoInlineStyles(container);
  });

  it('Tabs supports arrow key navigation and adjacent focus when closing a tab', async () => {
    const user = userEvent.setup();

    function TabsHarness() {
      const [tabs, setTabs] = useState(['a.ts', 'b.ts', 'c.ts']);
      const [active, setActive] = useState('b.ts');
      return (
        <Tabs value={active} onValueChange={setActive}>
          <TabsList aria-label="打开的文件">
            {tabs.map((name) => (
              <TabsTrigger
                key={name}
                value={name}
                onClose={() => {
                  const idx = tabs.indexOf(name);
                  const next = tabs.filter((item) => item !== name);
                  setTabs(next);
                  if (active === name) {
                    setActive(next[Math.min(idx, next.length - 1)] ?? '');
                  }
                }}
              >
                {name}
              </TabsTrigger>
            ))}
          </TabsList>
          {tabs.map((name) => (
            <TabsContent key={name} value={name}>
              内容:{name}
            </TabsContent>
          ))}
        </Tabs>
      );
    }

    const { container } = render(<TabsHarness />);
    const tabB = screen.getByRole('tab', { name: 'b.ts' });
    tabB.focus();
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(
      screen.getByRole('tab', { name: 'c.ts' }),
    );
    expect(screen.getByText('内容:c.ts')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '关闭 c.ts' }));
    expect(screen.queryByRole('tab', { name: 'c.ts' })).toBeNull();
    expect(screen.getByText('内容:b.ts')).toBeTruthy();
    assertNoInlineStyles(container);
  });

  it('PromptInput submits on Enter or Cmd/Ctrl+Enter, keeps Shift+Enter for newline, and blocks submit during IME composition', () => {
    const onSubmit = vi.fn();
    render(
      <PromptInput
        value="修复构建"
        onChange={() => {}}
        onSubmit={onSubmit}
        placeholder="输入任务"
      />,
    );

    const textarea = screen.getByPlaceholderText('输入任务');

    fireEvent.compositionStart(textarea);
    fireEvent.keyDown(textarea, { key: 'Enter' });
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true });
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.compositionEnd(textarea);
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true });
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.keyDown(textarea, { key: 'Enter' });
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true });
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it('MessageScroller pauses auto-follow when scrolled up and resumes via button', async () => {
    const user = userEvent.setup();
    const { container, rerender } = render(
      <MessageScroller followKey="1">
        <Message role={MessageRole.ASSISTANT}>初始回复</Message>
      </MessageScroller>,
    );

    const viewport = screen.getByTestId('message-scroller-viewport');
    Object.defineProperty(viewport, 'scrollHeight', {
      configurable: true,
      value: 1000,
    });
    Object.defineProperty(viewport, 'clientHeight', {
      configurable: true,
      value: 300,
    });
    viewport.scrollTop = 100;
    fireEvent.scroll(viewport);

    expect(screen.getByRole('button', { name: '返回底部' })).toBeTruthy();

    rerender(
      <MessageScroller followKey="2">
        <Message role={MessageRole.ASSISTANT}>流式增量</Message>
      </MessageScroller>,
    );
    expect(viewport.scrollTop).toBe(100);

    await user.click(screen.getByRole('button', { name: '返回底部' }));
    expect(viewport.scrollTop).toBe(1000);
    expect(screen.queryByRole('button', { name: '返回底部' })).toBeNull();
    assertNoInlineStyles(container);
  });

  it('TraceBlock, CodeBlock, Badge, and FileTree render cleanly without inline styles', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();

    const { container } = render(
      <div>
        <Badge variant="success">已就绪</Badge>
        <TraceBlock title="运行日志" status="running" defaultOpen>
          正在分析仓库...
        </TraceBlock>
        <CodeBlock language="ts" title="index.ts">
          {'export const ok = true;'}
        </CodeBlock>
        <FileTree aria-label="文件树">
          <FileTreeItem
            name="src"
            isDirectory
            expanded
            onToggle={() => {}}
            onSelect={() => {}}
          />
          <FileTreeItem
            name="index.ts"
            depth={1}
            badge="M"
            selected
            onSelect={onSelect}
          />
        </FileTree>
      </div>,
    );

    await user.click(screen.getByRole('treeitem', { name: /index\.ts/ }));
    expect(onSelect).toHaveBeenCalledTimes(1);

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    await user.click(screen.getByRole('button', { name: '复制代码' }));
    expect(writeText).toHaveBeenCalledWith('export const ok = true;');
    expect(screen.getByRole('button', { name: '已复制代码' })).toBeTruthy();
    assertNoInlineStyles(container);
  });

  it('ResizeHandle updates width via pointer drag, keyboard arrows, and double-click reset without inline styles', () => {
    const onChange = vi.fn();
    const onCommit = vi.fn();
    const { container } = render(
      <ResizeHandle
        label="调整项目栏宽度"
        value={272}
        min={200}
        max={424}
        step={8}
        defaultValue={272}
        direction={ResizeDirection.RIGHT}
        onChange={onChange}
        onCommit={onCommit}
      />,
    );

    const handle = screen.getByRole('separator', { name: '调整项目栏宽度' });
    fireEvent.pointerDown(handle, { button: 0, clientX: 272 });
    fireEvent.pointerMove(window, { clientX: 304 });
    fireEvent.pointerUp(window);
    expect(onChange).toHaveBeenCalledWith(304);
    expect(onCommit).toHaveBeenCalledWith(304);

    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenCalledWith(280);

    fireEvent.doubleClick(handle);
    expect(onChange).toHaveBeenCalledWith(272);
    assertNoInlineStyles(container);
  });

  it('Collapsible toggles data-open, aria-hidden, and inert without inline styles', () => {
    const { container, rerender } = render(
      <Collapsible open={false}>
        <button type="button">折叠内部按钮</button>
      </Collapsible>,
    );

    const panel = container.querySelector('.collapsible-panel');
    expect(panel).not.toBeNull();
    expect(panel?.getAttribute('data-open')).toBe('false');
    expect(panel?.getAttribute('aria-hidden')).toBe('true');
    expect(panel?.hasAttribute('inert')).toBe(true);
    assertNoInlineStyles(container);

    rerender(
      <Collapsible open={true}>
        <button type="button">折叠内部按钮</button>
      </Collapsible>,
    );
    expect(panel?.getAttribute('data-open')).toBe('true');
    expect(panel?.getAttribute('aria-hidden')).toBe('false');
    expect(panel?.hasAttribute('inert')).toBe(false);
    assertNoInlineStyles(container);
  });
});
