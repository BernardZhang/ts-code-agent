import { ArrowDown } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactNode,
} from 'react';
import { cn } from '../../lib/utils.js';
import { Button } from '../ui/button.js';

const BOTTOM_THRESHOLD_PX = 28;

export interface MessageScrollerProps extends HTMLAttributes<HTMLDivElement> {
  followKey?: string | number;
  viewportRef?: React.RefObject<HTMLDivElement | null>;
  children: ReactNode;
}

export function MessageScroller({
  followKey,
  viewportRef,
  className,
  children,
  ...props
}: MessageScrollerProps) {
  const internalRef = useRef<HTMLDivElement | null>(null);
  const resolvedRef = viewportRef ?? internalRef;
  const [paused, setPaused] = useState(false);

  const isNearBottom = useCallback((el: HTMLDivElement): boolean => {
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    return distance <= BOTTOM_THRESHOLD_PX;
  }, []);

  useEffect(() => {
    const el = resolvedRef.current;
    if (!el || paused) {
      return;
    }
    el.scrollTop = el.scrollHeight;
  }, [followKey, paused, resolvedRef]);

  const handleScroll = () => {
    const el = resolvedRef.current;
    if (!el) {
      return;
    }
    setPaused(!isNearBottom(el));
  };

  const jumpToBottom = () => {
    const el = resolvedRef.current;
    if (!el) {
      return;
    }
    el.scrollTop = el.scrollHeight;
    setPaused(false);
  };

  return (
    <div className={cn('relative flex min-h-0 flex-1 flex-col', className)}>
      <div
        ref={resolvedRef}
        data-testid="message-scroller-viewport"
        onScroll={handleScroll}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3"
        {...props}
      >
        {children}
      </div>
      {paused ? (
        <div className="pointer-events-none absolute right-4 bottom-3 flex justify-end">
          <Button
            size="sm"
            variant="secondary"
            onClick={jumpToBottom}
            className="pointer-events-auto shadow-sm"
          >
            <ArrowDown aria-hidden="true" className="h-3.5 w-3.5" />
            返回底部
          </Button>
        </div>
      ) : null}
    </div>
  );
}
