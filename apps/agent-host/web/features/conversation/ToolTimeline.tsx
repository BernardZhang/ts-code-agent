import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  Wrench,
} from 'lucide-react';
import { useState } from 'react';
import {
  TurnItemKind,
  TurnItemStatus,
  type TurnItem,
} from '../../../src/ui-contract.js';
import { Collapsible } from '../../components/ui/index.js';
import { cn } from '../../lib/utils.js';

export type ToolTurnItem = Extract<TurnItem, { kind: TurnItemKind.TOOL }>;

export enum TurnRenderSegmentKind {
  ITEM = 'item',
  TOOL_GROUP = 'tool_group',
}

export type TurnRenderSegment =
  | { kind: TurnRenderSegmentKind.ITEM; item: TurnItem }
  | {
      kind: TurnRenderSegmentKind.TOOL_GROUP;
      key: string;
      items: readonly ToolTurnItem[];
    };

export function groupTurnItems(
  items: readonly TurnItem[],
): readonly TurnRenderSegment[] {
  const segments: TurnRenderSegment[] = [];
  let pendingTools: ToolTurnItem[] = [];

  const flushTools = () => {
    if (pendingTools.length === 0) {
      return;
    }
    segments.push({
      kind: TurnRenderSegmentKind.TOOL_GROUP,
      key: pendingTools[0]!.itemId,
      items: pendingTools,
    });
    pendingTools = [];
  };

  for (const item of items) {
    if (item.kind === TurnItemKind.TOOL) {
      pendingTools.push(item);
    } else {
      flushTools();
      segments.push({ kind: TurnRenderSegmentKind.ITEM, item });
    }
  }
  flushTools();
  return segments;
}

function isRunningStatus(status: TurnItemStatus): boolean {
  return status === TurnItemStatus.RUNNING || status === TurnItemStatus.WAITING;
}

function isFailedStatus(status: TurnItemStatus): boolean {
  return status === TurnItemStatus.FAILED || status === TurnItemStatus.DECLINED;
}

function StatusIcon({ status }: { status: TurnItemStatus }) {
  if (isRunningStatus(status)) {
    return (
      <Loader2
        aria-hidden="true"
        className="h-3.5 w-3.5 shrink-0 animate-spin text-accent"
      />
    );
  }
  if (isFailedStatus(status)) {
    return (
      <AlertCircle
        aria-hidden="true"
        className="h-3.5 w-3.5 shrink-0 text-destructive"
      />
    );
  }
  if (status === TurnItemStatus.SUCCEEDED) {
    return (
      <CheckCircle2
        aria-hidden="true"
        className="h-3.5 w-3.5 shrink-0 text-success"
      />
    );
  }
  return (
    <Wrench
      aria-hidden="true"
      className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
    />
  );
}

function SingleToolRow({ item }: { item: ToolTurnItem }) {
  const hasDetails = item.data.paths.length > 1 || Boolean(item.data.errorCode);
  const [open, setOpen] = useState(isFailedStatus(item.status));
  const primaryPath = item.data.paths[0];

  return (
    <div className="rounded-lg border border-border/70 bg-surface-subtle/70 text-xs">
      <button
        type="button"
        aria-expanded={hasDetails ? open : undefined}
        disabled={!hasDetails}
        onClick={() => setOpen((prev) => !prev)}
        className={cn(
          'flex w-full items-center gap-2 px-3 py-1.5 text-left transition-colors',
          hasDetails
            ? 'hover:bg-surface-muted/60 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring'
            : 'cursor-default',
        )}
      >
        <StatusIcon status={item.status} />
        <span className="shrink-0 font-medium text-foreground">
          {item.data.name}
        </span>
        {primaryPath ? (
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">
            {primaryPath}
            {item.data.paths.length > 1
              ? ` 等 ${item.data.paths.length} 个文件`
              : ''}
          </span>
        ) : (
          <span className="flex-1" />
        )}
        {item.data.errorCode ? (
          <span className="shrink-0 font-mono text-[11px] text-destructive">
            {item.data.errorCode}
          </span>
        ) : null}
        {hasDetails ? (
          open ? (
            <ChevronDown
              aria-hidden="true"
              className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
            />
          ) : (
            <ChevronRight
              aria-hidden="true"
              className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
            />
          )
        ) : null}
      </button>
      {hasDetails ? (
        <Collapsible open={open}>
          <div className="space-y-1 border-t border-border/70 bg-surface px-3 py-2 font-mono text-[11px] text-muted-foreground">
            {item.data.paths.length > 0 ? (
              <div className="break-all">
                路径：{item.data.paths.join('、')}
              </div>
            ) : null}
            {item.data.errorCode ? (
              <div className="text-destructive">
                错误码：{item.data.errorCode}
              </div>
            ) : null}
          </div>
        </Collapsible>
      ) : null}
    </div>
  );
}

export interface ToolTimelineProps {
  items: readonly ToolTurnItem[];
}

export function ToolTimeline({ items }: ToolTimelineProps) {
  const runningItem = items.find((item) => isRunningStatus(item.status));
  const failedCount = items.filter((item) =>
    isFailedStatus(item.status),
  ).length;
  const completedCount = items.filter(
    (item) => item.status === TurnItemStatus.SUCCEEDED,
  ).length;
  const [open, setOpen] = useState(() => failedCount > 0);

  if (items.length === 0) {
    return null;
  }

  if (items.length === 1) {
    return <SingleToolRow item={items[0]!} />;
  }

  const distinctPaths = new Set(items.flatMap((item) => item.data.paths));
  const summaryStatus = runningItem
    ? TurnItemStatus.RUNNING
    : failedCount > 0
      ? TurnItemStatus.FAILED
      : TurnItemStatus.SUCCEEDED;

  const summaryText = runningItem
    ? `正在执行工具 · ${runningItem.data.name}（已完成 ${completedCount}/${items.length}）`
    : failedCount > 0
      ? `执行了 ${items.length} 个工具步骤（${failedCount} 项失败）`
      : `已执行 ${items.length} 个工具步骤`;

  return (
    <section
      aria-label="工具调用时间线"
      className="rounded-lg border border-border/70 bg-surface-subtle/70 text-xs"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left transition-colors hover:bg-surface-muted/60 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
      >
        <StatusIcon status={summaryStatus} />
        <span className="font-medium text-foreground">{summaryText}</span>
        {distinctPaths.size > 0 ? (
          <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
            · 涉及 {distinctPaths.size} 个路径
          </span>
        ) : (
          <span className="flex-1" />
        )}
        {open ? (
          <ChevronDown
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
          />
        ) : (
          <ChevronRight
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
          />
        )}
      </button>

      <Collapsible open={open}>
        <ol className="m-0 list-none space-y-1 border-t border-border/70 bg-surface px-3 py-2">
          {items.map((item) => (
            <li
              key={item.itemId}
              className="flex items-start gap-2 border-l-2 border-border pl-2.5 py-0.5"
            >
              <StatusIcon status={item.status} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="font-medium text-foreground">
                    {item.data.name}
                  </span>
                  {item.data.paths.length > 0 ? (
                    <span className="truncate font-mono text-[11px] text-muted-foreground">
                      {item.data.paths.join('、')}
                    </span>
                  ) : null}
                  {item.data.errorCode ? (
                    <span className="font-mono text-[11px] text-destructive">
                      {item.data.errorCode}
                    </span>
                  ) : null}
                </div>
              </div>
            </li>
          ))}
        </ol>
      </Collapsible>
    </section>
  );
}
