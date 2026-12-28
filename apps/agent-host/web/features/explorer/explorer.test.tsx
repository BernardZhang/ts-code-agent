// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { useState } from 'react';
import {
  ChangeKind,
  WorkspaceEntryKind,
  WorkspaceMode,
} from '../../../src/workspace-contract.js';
import { createWorkbenchQueryClient } from '../../api/index.js';
import { createFakeHostClient } from '../../api/fake-host-client.js';
import { ExplorerPanel } from './index.js';

afterEach(() => {
  cleanup();
});

describe('P8 Explorer and Diff panel', () => {
  it('switches projects with identical file paths without cross-talk and deduplicates refresh calls', async () => {
    const user = userEvent.setup();
    const queryClient = createWorkbenchQueryClient();
    const fake = createFakeHostClient();

    const workspaceCalls = vi.fn();
    const candidateCalls = vi.fn();
    const previewCalls = vi.fn();

    fake.override('getWorkspaceFiles', async (projectId) => {
      workspaceCalls(projectId ?? null);
      return {
        root: projectId === 'proj-b' ? '/work/b' : '/work/a',
        partial: false,
        entries: [{ path: 'index.ts', kind: WorkspaceEntryKind.FILE }],
      };
    });

    fake.override('getCandidateFiles', async (taskId) => {
      candidateCalls(taskId);
      return {
        candidateId: 'cand-1',
        patch: 'diff --git a/index.ts b/index.ts\n+export const v = 1;\n',
        files: [
          { path: 'index.ts', kind: ChangeKind.MODIFY, start: 0, end: 2 },
        ],
      };
    });

    fake.override('getPreview', async (input) => {
      previewCalls(input.workspace, input.path);
      return {
        path: input.path,
        size: 32,
        text: `content from ${input.workspace}`,
        binary: false,
        truncated: false,
      };
    });

    function Harness({
      workspacePath,
      projectId,
    }: {
      workspacePath: string;
      projectId: string;
    }) {
      const [selected, setSelected] = useState<string | null>('index.ts');
      return (
        <ExplorerPanel
          client={fake.client}
          workspace={{ mode: WorkspaceMode.DIRECTORY, path: workspacePath }}
          projectId={projectId}
          taskId="task-1"
          candidateId="cand-1"
          selectedFile={selected}
          onSelectFile={setSelected}
        />
      );
    }

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <Harness workspacePath="/work/a" projectId="proj-a" />
      </QueryClientProvider>,
    );

    expect(await screen.findByText(/\/work\/a/)).toBeTruthy();

    workspaceCalls.mockClear();
    candidateCalls.mockClear();
    previewCalls.mockClear();

    await user.click(screen.getByRole('button', { name: '刷新文件' }));

    await waitFor(() => {
      expect(workspaceCalls).toHaveBeenCalledTimes(1);
      expect(candidateCalls).toHaveBeenCalledTimes(1);
      expect(previewCalls).toHaveBeenCalledTimes(1);
    });

    rerender(
      <QueryClientProvider client={queryClient}>
        <Harness workspacePath="/work/b" projectId="proj-b" />
      </QueryClientProvider>,
    );

    expect(await screen.findByText(/\/work\/b/)).toBeTruthy();
  });

  it('filters both sections, copies the path and switches between source and diff', async () => {
    const user = userEvent.setup();
    const path = 'src/example.ts';
    const fake = createFakeHostClient();
    fake.override('getWorkspaceFiles', async () => ({
      root: '/work',
      partial: false,
      entries: [{ path, kind: WorkspaceEntryKind.FILE }],
    }));
    fake.override('getCandidateFiles', async () => ({
      candidateId: 'candidate',
      patch: '--- a/src/example.ts\n+++ b/src/example.ts\n-old\n+updated',
      files: [{ path, kind: ChangeKind.MODIFY, start: 0, end: 4 }],
    }));
    fake.override('getPreview', async () => ({
      path,
      text: 'original',
      size: 8,
      binary: false,
      truncated: false,
    }));
    render(
      <QueryClientProvider client={createWorkbenchQueryClient()}>
        <ExplorerPanel
          client={fake.client}
          workspace={{ path: '/work', mode: WorkspaceMode.DIRECTORY }}
          taskId="task"
          candidateId="candidate"
          selectedFile={path}
          onSelectFile={() => {}}
          hideTabs
        />
      </QueryClientProvider>,
    );
    const changed = within(
      await screen.findByRole('tree', { name: '已更改的文件' }),
    );
    expect(
      changed.getByRole('treeitem', { name: /example.ts.*\+1.*-1.*M/ }),
    ).toBeTruthy();
    const all = within(screen.getByRole('tree', { name: '所有文件' }));
    expect(all.queryByRole('treeitem', { name: /example.ts/ })).toBeNull();
    await user.type(
      screen.getByRole('textbox', { name: '过滤文件' }),
      'example',
    );
    expect(all.getByRole('treeitem', { name: /example.ts/ })).toBeTruthy();
    await user.type(screen.getByRole('textbox', { name: '过滤文件' }), 'zzz');
    expect(changed.queryAllByRole('treeitem')).toHaveLength(0);
    expect(all.queryAllByRole('treeitem')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: '收起文件树' }));
    expect(screen.queryByRole('tree')).toBeNull();
    const breadcrumb = screen.getByRole('button', {
      name: `复制相对路径 ${path}`,
    });
    expect(breadcrumb.textContent).toBe('src / example.ts');
    await user.click(breadcrumb);
    expect(await navigator.clipboard.readText()).toBe(path);
    expect(breadcrumb.textContent).toBe('已复制');
    const toggle = screen.getByRole('button', { name: '显示更改' });
    expect(screen.queryByText(/\+updated/)).toBeNull();
    await user.click(toggle);
    expect(await screen.findByText(/\+updated/)).toBeTruthy();
    await user.click(toggle);
    expect(await screen.findByText('original')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '展开文件树' }));
    expect(screen.getAllByRole('tree')).toHaveLength(2);
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('closes active tab cleanly and never renders dangling aria-labelledby', async () => {
    const user = userEvent.setup();
    const queryClient = createWorkbenchQueryClient();
    const fake = createFakeHostClient();

    fake.override('getWorkspaceFiles', async () => ({
      root: '/work/a',
      partial: false,
      entries: [
        { path: 'a.ts', kind: WorkspaceEntryKind.FILE },
        { path: 'bin.dat', kind: WorkspaceEntryKind.FILE },
      ],
    }));

    fake.override('getPreview', async (input) => ({
      path: input.path,
      size: 128,
      text: input.path === 'bin.dat' ? '' : 'export const a = 1;',
      binary: input.path === 'bin.dat',
      truncated: false,
    }));

    function Harness() {
      const [selected, setSelected] = useState<string | null>(null);
      return (
        <ExplorerPanel
          client={fake.client}
          workspace={{ mode: WorkspaceMode.DIRECTORY, path: '/work/a' }}
          selectedFile={selected}
          onSelectFile={setSelected}
        />
      );
    }

    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <Harness />
      </QueryClientProvider>,
    );

    await screen.findByRole('treeitem', { name: /a\.ts/ });

    const panelBefore = container.querySelector('[role="tabpanel"]');
    if (panelBefore) {
      expect(panelBefore.getAttribute('aria-labelledby')).toBeNull();
    }

    await user.click(screen.getByRole('treeitem', { name: /bin\.dat/ }));
    expect(await screen.findByText(/二进制文件/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '关闭 bin.dat' }));
    expect(screen.queryByRole('tab', { name: 'bin.dat' })).toBeNull();
    const dangling = container.querySelector('[aria-labelledby*="-1"]');
    expect(dangling).toBeNull();
  });

  it('collapses directories by default and toggles expand/collapse on click', async () => {
    const user = userEvent.setup();
    const queryClient = createWorkbenchQueryClient();
    const fake = createFakeHostClient();

    fake.override('getWorkspaceFiles', async () => ({
      root: '/work/a',
      partial: false,
      entries: [
        { path: 'src', kind: WorkspaceEntryKind.DIRECTORY },
        { path: 'src/nested.ts', kind: WorkspaceEntryKind.FILE },
      ],
    }));

    render(
      <QueryClientProvider client={queryClient}>
        <ExplorerPanel
          client={fake.client}
          workspace={{ mode: WorkspaceMode.DIRECTORY, path: '/work/a' }}
          selectedFile={null}
          onSelectFile={() => {}}
        />
      </QueryClientProvider>,
    );

    const srcDir = await screen.findByRole('treeitem', { name: /src/ });
    expect(srcDir.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('treeitem', { name: /nested\.ts/ })).toBeNull();

    await user.click(srcDir);
    expect(srcDir.getAttribute('aria-expanded')).toBe('true');
    expect(
      await screen.findByRole('treeitem', { name: /nested\.ts/ }),
    ).toBeTruthy();

    await user.click(srcDir);
    expect(srcDir.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('treeitem', { name: /nested\.ts/ })).toBeNull();
  });

  it('renders candidate diff for newly added HTML files without calling getPreview', async () => {
    const user = userEvent.setup();
    const queryClient = createWorkbenchQueryClient();
    const fake = createFakeHostClient();
    const previewSpy = vi.fn();

    fake.override('getWorkspaceFiles', async () => ({
      root: '/work/demos',
      partial: false,
      entries: [],
    }));
    fake.override('getCandidateFiles', async () => ({
      candidateId: 'cand-html',
      patch: [
        'diff --git a/index.html b/index.html',
        'new file mode 100644',
        '+<!doctype html><html><body>Tank Battle</body></html>',
      ].join('\n'),
      files: [{ path: 'index.html', kind: ChangeKind.ADD, start: 0, end: 3 }],
    }));
    fake.override('getPreview', previewSpy);

    function Harness() {
      const [selected, setSelected] = useState<string | null>(null);
      return (
        <ExplorerPanel
          client={fake.client}
          workspace={{ mode: WorkspaceMode.DIRECTORY, path: '/work/demos' }}
          taskId="task-html"
          candidateId="cand-html"
          selectedFile={selected}
          onSelectFile={setSelected}
        />
      );
    }

    render(
      <QueryClientProvider client={queryClient}>
        <Harness />
      </QueryClientProvider>,
    );

    expect(
      await screen.findByRole('button', { name: '已更改的文件' }),
    ).toBeTruthy();
    await user.click(
      await screen.findByRole('treeitem', { name: /index\.html/ }),
    );

    expect(await screen.findByText(/该文件为候选新增文件/)).toBeTruthy();
    expect(screen.getByText(/Tank Battle/)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(previewSpy).not.toHaveBeenCalled();
  });
});
