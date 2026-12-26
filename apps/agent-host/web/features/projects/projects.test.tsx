// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import {
  HostErrorCode,
  WorkspaceEntryKind,
  WorkspaceMode,
} from '../../../src/ui-contract.js';
import {
  createWorkbenchQueryClient,
  HostRequestError,
} from '../../api/index.js';
import { createFakeHostClient } from '../../api/fake-host-client.js';
import { ProjectDialog } from './index.js';

afterEach(() => {
  cleanup();
});

describe('Projects dialog features', () => {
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
});
