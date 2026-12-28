import { useEffect, useRef, useState } from 'react';
import { snapPaneWidth } from '../../lib/pane-widths.js';
import { cn } from '../../lib/utils.js';

export enum ResizeDirection {
  RIGHT = 'right',
  LEFT = 'left',
}

export interface ResizeHandleProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  direction: ResizeDirection;
  onChange: (nextWidth: number) => void;
  onCommit?: (finalWidth: number) => void;
  className?: string;
}

export function ResizeHandle({
  label,
  value,
  min,
  max,
  step,
  defaultValue,
  direction,
  onChange,
  onCommit,
  className,
}: ResizeHandleProps) {
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{
    startX: number;
    startWidth: number;
    lastWidth: number;
  } | null>(null);

  useEffect(() => {
    if (!dragging) {
      return;
    }
    document.documentElement.dataset.resizing = 'col';

    const onPointerMove = (event: PointerEvent) => {
      const state = dragRef.current;
      if (!state) {
        return;
      }
      const delta =
        direction === ResizeDirection.RIGHT
          ? event.clientX - state.startX
          : state.startX - event.clientX;
      const next = snapPaneWidth(state.startWidth + delta, min, max, step);
      if (next !== state.lastWidth) {
        state.lastWidth = next;
        onChange(next);
      }
    };

    const finishDrag = () => {
      const state = dragRef.current;
      dragRef.current = null;
      setDragging(false);
      delete document.documentElement.dataset.resizing;
      if (state) {
        onCommit?.(state.lastWidth);
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
      delete document.documentElement.dataset.resizing;
    };
  }, [direction, dragging, max, min, onChange, onCommit, step]);

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      tabIndex={0}
      title="拖拽调整宽度，双击恢复默认"
      onPointerDown={(event) => {
        if (event.button !== 0) {
          return;
        }
        event.preventDefault();
        dragRef.current = {
          startX: event.clientX,
          startWidth: value,
          lastWidth: value,
        };
        setDragging(true);
      }}
      onDoubleClick={() => {
        onChange(defaultValue);
        onCommit?.(defaultValue);
      }}
      onKeyDown={(event) => {
        let next: number | null = null;
        const growKey =
          direction === ResizeDirection.RIGHT ? 'ArrowRight' : 'ArrowLeft';
        const shrinkKey =
          direction === ResizeDirection.RIGHT ? 'ArrowLeft' : 'ArrowRight';

        if (event.key === growKey) {
          next = snapPaneWidth(value + step, min, max, step);
        } else if (event.key === shrinkKey) {
          next = snapPaneWidth(value - step, min, max, step);
        } else if (event.key === 'Home') {
          next = min;
        } else if (event.key === 'End') {
          next = max;
        }

        if (next !== null && next !== value) {
          event.preventDefault();
          onChange(next);
          onCommit?.(next);
        }
      }}
      className={cn(
        'group relative z-10 flex w-2 shrink-0 cursor-col-resize items-stretch justify-center select-none focus-visible:outline-none',
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'h-full w-px transition-all duration-150',
          dragging
            ? 'w-0.5 bg-accent'
            : 'bg-border group-hover:w-0.5 group-hover:bg-accent/75 group-focus-visible:w-0.5 group-focus-visible:bg-accent',
        )}
      />
    </div>
  );
}
