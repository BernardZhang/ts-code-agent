import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { cn } from '../../lib/utils.js';

interface IndexedEntry {
  index: number;
  title: string;
  role: 'user' | 'assistant';
  topOffset: number;
  node: HTMLElement;
}

export interface ConversationMapProps {
  scrollerRef: RefObject<HTMLElement | null>;
  threadRef: RefObject<HTMLElement | null>;
  scope: string;
  visible: boolean;
  onNavigate?: () => void;
  onIndexRebuild?: () => void;
}

function summarizeNode(node: HTMLElement, role: 'user' | 'assistant'): string {
  const raw = (node.textContent ?? '').trim().replace(/\s+/gu, ' ');
  if (!raw) {
    return role === 'user' ? '我的消息' : 'Code Agent 回复';
  }
  return raw.slice(0, 48);
}

export function ConversationMap({
  scrollerRef,
  threadRef,
  scope,
  visible,
  onNavigate,
  onIndexRebuild,
}: ConversationMapProps) {
  const [entries, setEntries] = useState<readonly IndexedEntry[]>([]);
  const [active, setActive] = useState(0);
  const entriesRef = useRef<readonly IndexedEntry[]>([]);
  const activeRef = useRef(0);
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const onIndexRebuildRef = useRef(onIndexRebuild);

  useEffect(() => {
    onIndexRebuildRef.current = onIndexRebuild;
  }, [onIndexRebuild]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    const thread = threadRef.current;
    if (!visible || !scroller || !thread) {
      entriesRef.current = [];
      return;
    }

    const rebuildIndex = () => {
      onIndexRebuildRef.current?.();
      const scrollerTop = scroller.getBoundingClientRect().top;
      const nodes = thread.querySelectorAll<HTMLElement>('[data-message-role]');
      const next: IndexedEntry[] = [];
      let idx = 0;
      for (const node of nodes) {
        const attr = node.getAttribute('data-message-role');
        if (attr !== 'user' && attr !== 'assistant') {
          continue;
        }
        const topOffset =
          node.getBoundingClientRect().top - scrollerTop + scroller.scrollTop;
        next.push({
          index: idx,
          title: summarizeNode(node, attr),
          role: attr,
          topOffset,
          node,
        });
        idx += 1;
      }
      entriesRef.current = next;
      setEntries(next);
    };

    const mutationObserver = new MutationObserver(rebuildIndex);
    mutationObserver.observe(thread, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(rebuildIndex)
        : null;
    resizeObserver?.observe(thread);

    rebuildIndex();

    return () => {
      mutationObserver.disconnect();
      resizeObserver?.disconnect();
    };
  }, [scrollerRef, threadRef, scope, visible]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!visible || !scroller) {
      return;
    }

    const onScroll = () => {
      const list = entriesRef.current;
      if (list.length === 0) {
        return;
      }
      const focusTop = scroller.scrollTop + scroller.clientHeight * 0.28;
      let nextActive = 0;
      for (let i = 0; i < list.length; i += 1) {
        const item = list[i];
        if (item && item.topOffset <= focusTop) {
          nextActive = i;
        }
      }
      if (nextActive !== activeRef.current) {
        activeRef.current = nextActive;
        setActive(nextActive);
      }
    };

    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
  }, [scrollerRef, scope, visible]);

  if (!visible || entries.length < 2) {
    return null;
  }

  const jumpTo = (index: number) => {
    const target = entries[index];
    const scroller = scrollerRef.current;
    if (!target || !scroller) {
      return;
    }
    onNavigate?.();
    scroller.scrollTop = Math.max(0, target.topOffset - 24);
    activeRef.current = index;
    setActive(index);
  };

  const handleKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    let next: number | null = null;
    if (event.key === 'ArrowDown') {
      next = Math.min(index + 1, entries.length - 1);
    } else if (event.key === 'ArrowUp') {
      next = Math.max(index - 1, 0);
    } else if (event.key === 'Home') {
      next = 0;
    } else if (event.key === 'End') {
      next = entries.length - 1;
    }
    if (next === null) {
      return;
    }
    event.preventDefault();
    activeRef.current = next;
    setActive(next);
    buttonRefs.current[next]?.focus();
  };

  return (
    <nav
      aria-label="对话内容导航"
      className="hidden w-44 shrink-0 flex-col gap-1 overflow-y-auto border-l border-border bg-surface-subtle p-2 xl:flex"
    >
      <div className="px-1.5 text-[11px] font-medium text-muted-foreground">
        对话导航
      </div>
      {entries.map((entry, idx) => (
        <button
          key={entry.index}
          ref={(el) => {
            buttonRefs.current[idx] = el;
          }}
          type="button"
          tabIndex={idx === active ? 0 : -1}
          aria-current={idx === active ? 'location' : undefined}
          onKeyDown={(event) => handleKeyDown(event, idx)}
          onClick={() => jumpTo(idx)}
          className={cn(
            'truncate rounded px-2 py-1 text-left text-[11px] transition-colors focus-visible:outline-2 focus-visible:outline-ring',
            idx === active
              ? 'bg-surface-muted font-medium text-foreground'
              : 'text-muted-foreground hover:bg-surface hover:text-foreground',
          )}
        >
          {entry.role === 'user' ? '问：' : '答：'}
          {entry.title}
        </button>
      ))}
    </nav>
  );
}
