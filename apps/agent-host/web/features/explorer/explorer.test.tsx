// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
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
          { path: 'index.ts', kind: ChangeKind.MODIFY, start: 0, end: 50 },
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
});
