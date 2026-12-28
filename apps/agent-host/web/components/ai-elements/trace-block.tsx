import { ChevronDown, ChevronRight } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { cn } from '../../lib/utils.js';
import { Badge } from '../ui/badge.js';

export type TraceBlockStatus = 'running' | 'completed' | 'failed' | 'idle';

export interface TraceBlockProps {
  title: string;
  status?: TraceBlockStatus;
  defaultOpen?: boolean;
  children?: ReactNode;
  className?: string;
}

const STATUS_LABEL: Record<TraceBlockStatus, string> = {
  running: '运行中',
  completed: '已完成',
  failed: '失败',
  idle: '待命',
};

const STATUS_VARIANT: Record<
  TraceBlockStatus,
  'default' | 'secondary' | 'destructive' | 'success'
> = {
  running: 'default',
  completed: 'success',
  failed: 'destructive',
  idle: 'secondary',
};

export function TraceBlock({
  title,
  status = 'idle',
  defaultOpen = false,
  children,
  className,
}: TraceBlockProps) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <section
      className={cn(
        'overflow-hidden rounded-lg border border-border bg-surface-subtle',
        className,
      )}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-foreground hover:bg-surface-muted/60 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
      >
        <span className="inline-flex items-center gap-1.5">
          {open ? (
            <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
          ) : (
            <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />
          )}
          <span>{title}</span>
        </span>
        <Badge variant={STATUS_VARIANT[status]}>{STATUS_LABEL[status]}</Badge>
      </button>
      {open ? (
        <div className="border-t border-border bg-surface px-3 py-2 font-mono text-xs whitespace-pre-wrap text-foreground">
          {children}
        </div>
      ) : null}
    </section>
  );
}
