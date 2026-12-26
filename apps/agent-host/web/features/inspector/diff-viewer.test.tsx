// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { ChangeKind } from '../../../src/workspace-contract.js';
import { DiffViewer } from './DiffViewer.js';

afterEach(() => {
  cleanup();
});

const SAMPLE_PATCH = [
  'diff --git a/src/a.ts b/src/a.ts',
  'index 1111111..2222222 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1,2 +1,3 @@',
  ' export const a = 1;',
  '-export const b = 2;',
  '+export const b = 3;',
  '+export const c = 4;',
  'diff --git a/src/b.ts b/src/b.ts',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/src/b.ts',
  '@@ -0,0 +1,1 @@',
  '+export const created = true;',
].join('\n');

describe('DiffViewer', () => {
  it('groups multi-file patches with dual line numbers, collapsible file cards, and hunk review toggles', async () => {
    const user = userEvent.setup();
    const onToggleReview = vi.fn();
    const onJumpToLine = vi.fn();

    const { container } = render(
      <DiffViewer
        patch={SAMPLE_PATCH}
        files={[
          { path: 'src/a.ts', kind: ChangeKind.MODIFY, start: 0, end: 9 },
          { path: 'src/b.ts', kind: ChangeKind.ADD, start: 9, end: 15 },
        ]}
        reviewDetails={[
          {
            id: 'hunk-a-1',
            path: 'src/a.ts',
            line: 4,
            header: '@@ -1,2 +1,3 @@',
          },
        ]}
        reviewable
        reviewItemIds={['hunk-a-1']}
        reviewedItemIds={[]}
        pendingReviewId={null}
        onToggleReview={onToggleReview}
        onJumpToLine={onJumpToLine}
      />,
    );

    expect(screen.getByText('2 个文件')).toBeTruthy();
    expect(container.textContent).toContain('export const b = 3;');
    expect(container.textContent).toContain('export const created = true;');
    expect(container.querySelectorAll('.hljs-keyword').length).toBeGreaterThan(
      0,
    );

    const checkbox = screen.getByRole('checkbox', {
      name: /审阅 src\/a\.ts/,
    });
    await user.click(checkbox);
    expect(onToggleReview).toHaveBeenCalledWith('hunk-a-1');

    await user.click(screen.getByRole('button', { name: /src\/b\.ts/ }));
    expect(container.textContent).not.toContain('export const created = true;');

    await user.click(screen.getByRole('button', { name: /^b\.ts/ }));
    expect(onJumpToLine).toHaveBeenCalledWith(9);
    expect(container.textContent).toContain('export const created = true;');
    expect(container.querySelectorAll('[style]').length).toBe(0);
  });
});
