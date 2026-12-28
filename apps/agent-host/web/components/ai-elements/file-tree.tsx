import { ChevronDown, ChevronRight, FileText, Folder } from 'lucide-react';
import type { HTMLAttributes } from 'react';
import { writeDraggedReferencePath } from '../../lib/drag-reference.js';
import { cn } from '../../lib/utils.js';
import { Badge } from '../ui/badge.js';

const DEPTH_PADDING = [
  'pl-2',
  'pl-5',
  'pl-8',
  'pl-11',
  'pl-14',
  'pl-17',
  'pl-20',
] as const;

export function FileTree({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      role="tree"
      className={cn('flex flex-col gap-0.5 text-xs', className)}
      {...props}
    />
  );
}

export interface FileTreeItemProps {
  name: string;
  depth?: number;
  isDirectory?: boolean;
  expanded?: boolean;
  selected?: boolean;
  badge?: string;
  addedLines?: number;
  removedLines?: number;
  dragPath?: string;
  onToggle?: () => void;
  onSelect: () => void;
}

export function FileTreeItem({
  name,
  depth = 0,
  isDirectory = false,
  expanded = false,
  selected = false,
  badge,
  addedLines,
  removedLines,
  dragPath,
  onToggle,
  onSelect,
}: FileTreeItemProps) {
  const paddingClass =
    DEPTH_PADDING[Math.min(Math.max(depth, 0), DEPTH_PADDING.length - 1)] ??
    'pl-2';
  const hasStats =
    (addedLines !== undefined && addedLines > 0) ||
    (removedLines !== undefined && removedLines > 0);

  return (
    <button
      type="button"
      role="treeitem"
      aria-selected={selected}
      aria-expanded={isDirectory ? expanded : undefined}
      draggable={Boolean(dragPath)}
      onDragStart={
        dragPath
          ? (event) => writeDraggedReferencePath(event.dataTransfer, dragPath)
          : undefined
      }
      onClick={() => {
        if (isDirectory && onToggle) {
          onToggle();
        }
        onSelect();
      }}
      className={cn(
        'flex w-full items-center justify-between gap-2 rounded-md py-1.5 pr-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring',
        paddingClass,
        selected
          ? 'bg-surface-muted font-medium text-foreground'
          : 'text-foreground hover:bg-surface-subtle',
      )}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        {isDirectory ? (
          expanded ? (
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
        ) : (
          <FileText
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
          />
        )}
        {isDirectory ? (
          <Folder
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0 text-accent"
          />
        ) : null}
        <span className="truncate">{name}</span>
      </span>
      {hasStats || badge ? (
        <span className="flex shrink-0 items-center gap-1 font-mono text-[10px] tabular-nums">
          {addedLines !== undefined && addedLines > 0 ? (
            <span className="text-success">+{addedLines}</span>
          ) : null}
          {removedLines !== undefined && removedLines > 0 ? (
            <span className="text-destructive">-{removedLines}</span>
          ) : null}
          {badge ? (
            <Badge variant="outline" className="shrink-0 font-mono text-[10px]">
              {badge}
            </Badge>
          ) : null}
        </span>
      ) : null}
    </button>
  );
}
