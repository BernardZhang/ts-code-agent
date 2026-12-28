import { AudioLines, Bookmark } from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { cn } from '../../lib/utils.js';
import {
  AudioCaptureSource,
  AudioRhythmStatus,
  useAudioAnalyser,
} from './use-audio-spectrum.js';

export enum TurnSemantic {
  CHAT = 'chat',
  TOOL = 'tool',
  CHANGE = 'change',
  ALERT = 'alert',
}

const TURN_SEMANTIC_LABEL: Partial<Record<TurnSemantic, string>> = {
  [TurnSemantic.TOOL]: '含工具',
  [TurnSemantic.CHANGE]: '含变更',
  [TurnSemantic.ALERT]: '需关注',
};

function parseTurnSemantic(value: string | null | undefined): TurnSemantic {
  if (
    value === TurnSemantic.TOOL ||
    value === TurnSemantic.CHANGE ||
    value === TurnSemantic.ALERT
  ) {
    return value;
  }
  return TurnSemantic.CHAT;
}

interface IndexedTurnEntry {
  index: number;
  title: string;
  snippet: string;
  semantic: TurnSemantic;
  topOffset: number;
  node: HTMLElement;
}

export interface ConversationMapProps {
  scrollerRef: RefObject<HTMLElement | null>;
  threadRef: RefObject<HTMLElement | null>;
  scope: string;
  visible: boolean;
  isStreaming?: boolean;
  preferSystemAudio?: boolean;
  onNavigate?: () => void;
  onIndexRebuild?: () => void;
}

const DANCE_CLASSES = [
  'map-bar-dance-0',
  'map-bar-dance-1',
  'map-bar-dance-2',
  'map-bar-dance-3',
] as const;

function cleanText(node: HTMLElement, maxLen: number): string {
  return (node.textContent ?? '').trim().replace(/\s+/gu, ' ').slice(0, maxLen);
}

function getSemanticTintClass(semantic: TurnSemantic): string | null {
  if (semantic === TurnSemantic.CHANGE) {
    return 'bg-success/80';
  }
  if (semantic === TurnSemantic.ALERT) {
    return 'bg-warning/85';
  }
  if (semantic === TurnSemantic.TOOL) {
    return 'bg-accent/70';
  }
  return null;
}

function getTickClass(
  idx: number,
  active: number,
  hovered: number | null,
  isBookmarked: boolean,
  semantic: TurnSemantic,
  isStreaming: boolean,
): string {
  const danceClass = isStreaming
    ? DANCE_CLASSES[idx % DANCE_CLASSES.length]
    : undefined;
  const semanticTint = getSemanticTintClass(semantic);

  if (hovered !== null) {
    const dist = Math.abs(idx - hovered);
    if (dist === 0) {
      return cn('h-[2.5px] w-6', semanticTint ?? 'bg-foreground');
    }
    if (dist === 1) {
      return cn(
        'h-[2px] w-4',
        isBookmarked
          ? 'bg-accent/80'
          : (semanticTint ?? 'bg-muted-foreground/45'),
      );
    }
    if (dist === 2) {
      return cn(
        'h-[2px] w-3',
        isBookmarked
          ? 'bg-accent/70'
          : (semanticTint ?? 'bg-muted-foreground/35'),
      );
    }
    if (dist === 3) {
      return cn(
        'h-[2px] w-2',
        isBookmarked
          ? 'bg-accent/60'
          : (semanticTint ?? 'bg-muted-foreground/30'),
      );
    }
    return cn(
      'h-[2px] w-1.5',
      isBookmarked
        ? 'bg-accent/50'
        : (semanticTint ?? 'bg-muted-foreground/25'),
    );
  }

  // Default state: uniform short bars; semantic tint or active state highlights key turns.
  const isNearActive = Math.abs(idx - active) <= 1;
  return cn(
    'h-[2px] w-2.5',
    isBookmarked
      ? 'bg-accent/80'
      : semanticTint
        ? semanticTint
        : idx === active
          ? 'bg-foreground/75'
          : isNearActive
            ? 'bg-foreground/45'
            : 'bg-muted-foreground/30',
    danceClass,
  );
}

export function ConversationMap({
  scrollerRef,
  threadRef,
  scope,
  visible,
  isStreaming = false,
  preferSystemAudio = false,
  onNavigate,
  onIndexRebuild,
}: ConversationMapProps) {
  const [entries, setEntries] = useState<readonly IndexedTurnEntry[]>([]);
  const [active, setActive] = useState(0);
  const [hovered, setHovered] = useState<number | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [bookmarked, setBookmarked] = useState<ReadonlySet<number>>(
    () => new Set(),
  );
  const entriesRef = useRef<readonly IndexedTurnEntry[]>([]);
  const activeRef = useRef(0);
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const barRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const onIndexRebuildRef = useRef(onIndexRebuild);

  const audio = useAudioAnalyser(barRefs, entries.length, preferSystemAudio);

  useEffect(() => {
    onIndexRebuildRef.current = onIndexRebuild;
  }, [onIndexRebuild]);

  useEffect(() => {
    setBookmarked(new Set());
  }, [scope]);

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
      const next: IndexedTurnEntry[] = [];

      for (const node of nodes) {
        const attr = node.getAttribute('data-message-role');
        if (attr !== 'user' && attr !== 'assistant') {
          continue;
        }
        const topOffset =
          node.getBoundingClientRect().top - scrollerTop + scroller.scrollTop;

        const semantic = parseTurnSemantic(
          node
            .closest<HTMLElement>('[data-turn-semantic]')
            ?.getAttribute('data-turn-semantic'),
        );

        if (attr === 'user') {
          next.push({
            index: next.length,
            title: cleanText(node, 64) || '我的消息',
            snippet: '',
            semantic,
            topOffset,
            node,
          });
        } else {
          const snippet = cleanText(node, 160);
          const last = next.at(-1);
          if (last && !last.snippet) {
            last.snippet = snippet;
            if (last.semantic === TurnSemantic.CHAT) {
              last.semantic = semantic;
            }
          } else if (last) {
            last.snippet = `${last.snippet} ${snippet}`.slice(0, 160);
          } else {
            next.push({
              index: next.length,
              title: 'Code Agent 回复',
              snippet,
              semantic,
              topOffset,
              node,
            });
          }
        }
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

  const toggleBookmark = (index: number) => {
    setBookmarked((prev) => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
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
    } else if (event.key === 'Escape') {
      setPreviewOpen(false);
      setHovered(null);
      return;
    }
    if (next === null) {
      return;
    }
    event.preventDefault();
    activeRef.current = next;
    setActive(next);
    setHovered(next);
    buttonRefs.current[next]?.focus();
  };

  const focusIdx = Math.min(hovered ?? active, entries.length - 1);
  const focusedEntry = entries[focusIdx];
  const isAudioActive = audio.status === AudioRhythmStatus.ACTIVE;
  const sourceLabel =
    audio.source === AudioCaptureSource.SYSTEM ? '系统音频' : '麦克风';
  const audioButtonLabel = isAudioActive
    ? `关闭音乐律动（当前：${sourceLabel}）`
    : audio.status === AudioRhythmStatus.DENIED
      ? '音频权限被拒绝，请在系统/浏览器设置中允许麦克风或音频捕获后重试'
      : audio.status === AudioRhythmStatus.UNAVAILABLE
        ? '当前环境不支持 Web Audio 音频监听'
        : '开启音乐律动';

  return (
    <nav
      aria-label="对话内容导航"
      onMouseEnter={() => setPreviewOpen(true)}
      onMouseLeave={() => {
        setPreviewOpen(false);
        setHovered(null);
      }}
      onFocus={() => setPreviewOpen(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setPreviewOpen(false);
          setHovered(null);
        }
      }}
      className="pointer-events-auto relative hidden w-10 shrink-0 flex-col items-start justify-center pl-3 md:flex"
    >
      <div className="flex max-h-72 flex-col items-start justify-center gap-1 overflow-y-auto py-2">
        {entries.map((entry, idx) => {
          const isBookmarked = bookmarked.has(idx);
          const accessibleLabel = entry.snippet
            ? `${entry.title} · ${entry.snippet}`
            : entry.title;
          return (
            <button
              key={entry.index}
              ref={(el) => {
                buttonRefs.current[idx] = el;
              }}
              type="button"
              tabIndex={idx === active ? 0 : -1}
              aria-label={accessibleLabel}
              aria-current={idx === active ? 'location' : undefined}
              onMouseEnter={() => setHovered(idx)}
              onFocus={() => setHovered(idx)}
              onKeyDown={(event) => handleKeyDown(event, idx)}
              onClick={() => jumpTo(idx)}
              className="flex h-3 w-9 cursor-pointer items-center justify-start rounded focus-visible:outline-2 focus-visible:outline-ring"
            >
              <span
                ref={(el) => {
                  barRefs.current[idx] = el;
                }}
                aria-hidden="true"
                data-turn-semantic={entry.semantic}
                className={cn(
                  'map-bar-tick block rounded-full',
                  getTickClass(
                    idx,
                    active,
                    hovered,
                    isBookmarked,
                    entry.semantic,
                    isStreaming,
                  ),
                )}
              />
            </button>
          );
        })}
      </div>

      <button
        type="button"
        aria-label={audioButtonLabel}
        aria-pressed={isAudioActive}
        title={audioButtonLabel}
        onClick={() => void audio.toggle()}
        className={cn(
          'mt-2 inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors focus-visible:outline-2 focus-visible:outline-ring',
          isAudioActive
            ? 'bg-accent/15 text-accent'
            : audio.status === AudioRhythmStatus.DENIED ||
                audio.status === AudioRhythmStatus.UNAVAILABLE
              ? 'text-warning opacity-80 hover:bg-surface-muted'
              : 'text-muted-foreground opacity-45 hover:bg-surface-muted hover:text-foreground hover:opacity-100',
        )}
      >
        <AudioLines
          aria-hidden="true"
          className={cn('h-3.5 w-3.5', isAudioActive && 'animate-pulse')}
        />
      </button>

      {previewOpen && focusedEntry ? (
        <div
          role="region"
          aria-label="对话导航预览"
          className="absolute left-11 top-1/2 z-20 w-80 -translate-y-1/2 rounded-2xl border border-border bg-surface p-4 shadow-md"
        >
          <div className="flex items-start justify-between gap-2">
            <button
              type="button"
              onClick={() => jumpTo(focusIdx)}
              className="min-w-0 flex-1 text-left focus-visible:outline-2 focus-visible:outline-ring"
            >
              <div className="flex items-center gap-2">
                <div className="line-clamp-1 text-sm font-semibold text-foreground">
                  {focusedEntry.title}
                </div>
                {TURN_SEMANTIC_LABEL[focusedEntry.semantic] ? (
                  <span className="shrink-0 rounded-full border border-border bg-surface-subtle px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                    {TURN_SEMANTIC_LABEL[focusedEntry.semantic]}
                  </span>
                ) : null}
              </div>
              {focusedEntry.snippet ? (
                <p className="mt-1.5 mb-0 line-clamp-3 text-xs leading-relaxed text-muted-foreground">
                  {focusedEntry.snippet}
                </p>
              ) : null}
            </button>
            <button
              type="button"
              aria-label={
                bookmarked.has(focusIdx) ? '取消收藏此轮对话' : '收藏此轮对话'
              }
              aria-pressed={bookmarked.has(focusIdx)}
              onClick={() => toggleBookmark(focusIdx)}
              className={cn(
                'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-ring',
                bookmarked.has(focusIdx)
                  ? 'text-accent'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Bookmark
                aria-hidden="true"
                className={cn(
                  'h-4 w-4',
                  bookmarked.has(focusIdx) && 'fill-current',
                )}
              />
            </button>
          </div>
        </div>
      ) : null}
    </nav>
  );
}
