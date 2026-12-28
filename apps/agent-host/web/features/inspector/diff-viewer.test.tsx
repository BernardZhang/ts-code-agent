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

    const fileBToggle = screen.getByRole('button', { name: /src\/b\.ts/ });
    const fileBSection = fileBToggle.closest('section');
    const fileBPanel = fileBSection?.querySelector('.collapsible-panel');
    await user.click(fileBToggle);
    expect(fileBToggle.getAttribute('aria-expanded')).toBe('false');
    expect(fileBPanel?.getAttribute('data-open')).toBe('false');
    expect(fileBPanel?.hasAttribute('inert')).toBe(true);

    await user.click(screen.getByRole('button', { name: /^b\.ts/ }));
    expect(onJumpToLine).toHaveBeenCalledWith(9);
    expect(fileBToggle.getAttribute('aria-expanded')).toBe('true');
    expect(fileBPanel?.getAttribute('data-open')).toBe('true');
    expect(fileBPanel?.hasAttribute('inert')).toBe(false);
    expect(container.textContent).toContain('export const created = true;');
    expect(container.querySelectorAll('[style]').length).toBe(0);
  });

  it('auto-expands and spotlights a targeted file card when spotlightPath and spotlightToken are provided', async () => {
    const user = userEvent.setup();
    const { container, rerender } = render(
      <DiffViewer
        patch={SAMPLE_PATCH}
        files={[
          { path: 'src/a.ts', kind: ChangeKind.MODIFY, start: 0, end: 9 },
          { path: 'src/b.ts', kind: ChangeKind.ADD, start: 9, end: 15 },
        ]}
        reviewable={false}
        pendingReviewId={null}
        onToggleReview={vi.fn()}
      />,
    );

    const fileBToggle = screen.getByRole('button', { name: /src\/b\.ts/ });
    const fileBSection = fileBToggle.closest('section');
    await user.click(fileBToggle);
    expect(fileBToggle.getAttribute('aria-expanded')).toBe('false');

    rerender(
      <DiffViewer
        patch={SAMPLE_PATCH}
        files={[
          { path: 'src/a.ts', kind: ChangeKind.MODIFY, start: 0, end: 9 },
          { path: 'src/b.ts', kind: ChangeKind.ADD, start: 9, end: 15 },
        ]}
        reviewable={false}
        pendingReviewId={null}
        onToggleReview={vi.fn()}
        spotlightPath="src/b.ts"
        spotlightToken="tok-1"
      />,
    );

    expect(fileBToggle.getAttribute('aria-expanded')).toBe('true');
    expect(fileBSection?.getAttribute('data-spotlight')).toBe('active');
    expect(container.querySelectorAll('[style]').length).toBe(0);
  });

  it('renders segmented review energy bar, softens reviewed hunks, and supports J/K/Space keyboard review', async () => {
    const user = userEvent.setup();
    const onToggleReview = vi.fn();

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
          {
            id: 'hunk-b-1',
            path: 'src/b.ts',
            line: 13,
            header: '@@ -0,0 +1,1 @@',
          },
        ]}
        reviewable
        reviewItemIds={['hunk-a-1', 'hunk-b-1']}
        reviewedItemIds={['hunk-a-1']}
        pendingReviewId={null}
        onToggleReview={onToggleReview}
      />,
    );

    expect(screen.getByText('已审阅 1 / 2')).toBeTruthy();
    const segments = container.querySelectorAll('[data-segment-state]');
    expect(segments.length).toBe(2);
    expect(segments[0]?.getAttribute('data-segment-state')).toBe('reviewed');
    expect(segments[1]?.getAttribute('data-segment-state')).toBe('pending');

    const hunks = container.querySelectorAll('[data-hunk-reviewed]');
    expect(hunks.length).toBe(2);
    expect(hunks[0]?.getAttribute('data-hunk-reviewed')).toBe('true');
    expect(hunks[1]?.getAttribute('data-hunk-reviewed')).toBe('false');

    const viewer = screen.getByRole('region', { name: '代码差异审阅区' });
    viewer.focus();
    await user.keyboard('j');
    expect(hunks[0]?.getAttribute('data-hunk-active')).toBe('true');

    await user.keyboard('j');
    expect(hunks[1]?.getAttribute('data-hunk-active')).toBe('true');

    await user.keyboard(' ');
    expect(onToggleReview).toHaveBeenCalledWith('hunk-b-1');

    await user.keyboard('k');
    expect(hunks[0]?.getAttribute('data-hunk-active')).toBe('true');
    expect(container.querySelectorAll('[style]').length).toBe(0);
  });
});
