// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import {
  TurnItemKind,
  TurnItemStatus,
  type TurnItem,
} from '../../../src/ui-contract.js';
import {
  ToolTimeline,
  TurnRenderSegmentKind,
  groupTurnItems,
  type ToolTurnItem,
} from './ToolTimeline.js';

afterEach(() => {
  cleanup();
});

function makeToolItem(
  itemId: string,
  name: string,
  status: TurnItemStatus,
  paths: string[],
  errorCode: string | null = null,
): ToolTurnItem {
  return {
    itemId,
    ordinal: 1,
    kind: TurnItemKind.TOOL,
    status,
    data: {
      runId: 'run-1',
      toolCallId: itemId,
      name,
      paths,
      count: null,
      elapsedMs: null,
      errorCode,
    },
  };
}

describe('ToolTimeline and groupTurnItems', () => {
  it('groups consecutive tool calls and keeps non-tool items separated', () => {
    const items: TurnItem[] = [
      makeToolItem('t1', 'read_file', TurnItemStatus.SUCCEEDED, ['a.ts']),
      makeToolItem('t2', 'search_code', TurnItemStatus.SUCCEEDED, ['b.ts']),
      {
        itemId: 'a1',
        ordinal: 3,
        kind: TurnItemKind.ASSISTANT,
        status: TurnItemStatus.SUCCEEDED,
        data: {
          runId: 'run-1',
          step: 2,
          text: 'done',
          final: true,
          truncated: false,
          inputTokens: null,
          outputTokens: null,
        },
      },
    ];

    const segments = groupTurnItems(items);
    expect(segments).toHaveLength(2);
    expect(segments[0]?.kind).toBe(TurnRenderSegmentKind.TOOL_GROUP);
    expect(segments[1]?.kind).toBe(TurnRenderSegmentKind.ITEM);
  });

  it('collapses succeeded multi-tool runs by default and expands on click without inline styles', async () => {
    const user = userEvent.setup();
    const { container } = render(
      <ToolTimeline
        items={[
          makeToolItem('t1', 'read_file', TurnItemStatus.SUCCEEDED, [
            'src/a.ts',
          ]),
          makeToolItem('t2', 'search_code', TurnItemStatus.SUCCEEDED, [
            'src/b.ts',
          ]),
        ]}
      />,
    );

    const toggle = screen.getByRole('button', {
      name: /已执行 2 个工具步骤/,
    });
    const panel = container.querySelector('.collapsible-panel');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(panel?.getAttribute('data-open')).toBe('false');
    expect(panel?.getAttribute('aria-hidden')).toBe('true');
    expect(panel?.hasAttribute('inert')).toBe(true);

    await user.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(panel?.getAttribute('data-open')).toBe('true');
    expect(panel?.getAttribute('aria-hidden')).toBe('false');
    expect(panel?.hasAttribute('inert')).toBe(false);
    expect(screen.getByText('src/a.ts')).toBeTruthy();
    expect(screen.getByText('src/b.ts')).toBeTruthy();
    expect(container.querySelectorAll('[style]').length).toBe(0);
  });
});
