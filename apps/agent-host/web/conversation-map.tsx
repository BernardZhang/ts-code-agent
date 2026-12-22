import React, { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, RefObject } from 'react';

interface MapEntry {
  top: number;
  width: number;
  title: string;
  excerpt: string;
  kind: 'user' | 'agent';
  node: HTMLElement;
  offset: number;
}

interface Props {
  conversation: RefObject<HTMLElement | null>;
  thread: RefObject<HTMLElement | null>;
  scope: string;
  visible: boolean;
  onNavigate: () => void;
}

const blockSelector = 'h1, h2, h3, h4, h5, h6, p, li, pre, blockquote';

function blocksInTurn(turn: HTMLElement): HTMLElement[] {
  if (turn.classList.contains('user-turn')) {
    return [turn];
  }
  const blocks = Array.from(turn.querySelectorAll<HTMLElement>(blockSelector));
  const outer = blocks.filter(
    (block) =>
      !block.parentElement?.closest(blockSelector) &&
      block.getBoundingClientRect().height > 0 &&
      block.textContent?.trim(),
  );
  return outer.length ? outer : [turn];
}

function previewText(node: HTMLElement, kind: MapEntry['kind']) {
  const raw = (node.innerText || node.textContent || '').trim();
  const lines = raw
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  const first = lines[0] ?? '';
  const sentenceEnd = kind === 'agent' ? first.search(/[。！？.!?]/) : -1;
  const splitAt =
    sentenceEnd > 0 && sentenceEnd < 54
      ? sentenceEnd + 1
      : Math.min(first.length, 54);
  const title = first.slice(0, splitAt);
  const excerpt = [first.slice(splitAt), ...lines.slice(1)]
    .filter(Boolean)
    .join(' ');
  return {
    title: title || (kind === 'user' ? '我的消息' : 'Code Agent 回复'),
    excerpt: excerpt.slice(0, 280),
  };
}

export function ConversationMap({
  conversation,
  thread,
  scope,
  visible,
  onNavigate,
}: Props) {
  const [entries, setEntries] = useState<MapEntry[]>([]);
  const [active, setActive] = useState(0);
  const [hovered, setHovered] = useState<number | null>(null);
  const marks = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    const scroller = conversation.current;
    const content = thread.current;
    if (!visible || !scroller || !content) {
      return;
    }
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const scrollerTop = scroller.getBoundingClientRect().top;
        const height = Math.max(scroller.scrollHeight, 1);
        const next: MapEntry[] = [];
        for (const turn of content.querySelectorAll<HTMLElement>(
          '.user-turn, .agent-turn',
        )) {
          const kind = turn.classList.contains('user-turn') ? 'user' : 'agent';
          for (const block of blocksInTurn(turn)) {
            const bounds = block.getBoundingClientRect();
            const rows = Math.min(
              5,
              Math.max(1, Math.round(bounds.height / 28)),
            );
            const preview = previewText(block, kind);
            for (let row = 0; row < rows; row += 1) {
              const offset = (row / rows) * bounds.height;
              const contentTop =
                bounds.top - scrollerTop + scroller.scrollTop + offset;
              next.push({
                top: Math.max(0, Math.min(100, (contentTop / height) * 100)),
                width: row === 0 ? 100 : row % 3 === 0 ? 72 : 86,
                ...preview,
                kind,
                node: block,
                offset,
              });
            }
          }
        }
        setEntries(next);
        const focusTop = scroller.scrollTop + scroller.clientHeight * 0.28;
        let current = 0;
        next.forEach((entry, index) => {
          if ((entry.top / 100) * height <= focusTop) {
            current = index;
          }
        });
        setActive(current);
      });
    };
    const resize = new ResizeObserver(measure);
    resize.observe(scroller);
    resize.observe(content);
    const mutation = new MutationObserver(measure);
    mutation.observe(content, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    scroller.addEventListener('scroll', measure, { passive: true });
    measure();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutation.disconnect();
      scroller.removeEventListener('scroll', measure);
    };
  }, [conversation, thread, scope, visible]);

  if (!visible || entries.length < 2) {
    return null;
  }

  const navigate = (index: number) => {
    const entry = entries[index];
    const scroller = conversation.current;
    if (!entry || !scroller) {
      return;
    }
    onNavigate();
    scroller.scrollTop +=
      entry.node.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top +
      entry.offset -
      28;
    setActive(index);
  };

  const onKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    const next =
      event.key === 'ArrowDown'
        ? Math.min(index + 1, entries.length - 1)
        : event.key === 'ArrowUp'
          ? Math.max(index - 1, 0)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? entries.length - 1
              : null;
    if (next === null) {
      return;
    }
    event.preventDefault();
    setActive(next);
    setHovered(next);
    marks.current[next]?.focus();
  };

  const nearestEntry = (clientY: number, track: HTMLElement) => {
    const bounds = track.getBoundingClientRect();
    const percent = ((clientY - bounds.top) / bounds.height) * 100;
    let nearest = 0;
    let distance = Infinity;
    entries.forEach((entry, index) => {
      const difference = Math.abs(entry.top - percent);
      if (difference < distance) {
        nearest = index;
        distance = difference;
      }
    });
    return nearest;
  };

  const preview = hovered === null ? null : entries[hovered];
  return (
    <nav className="conversation-map" aria-label="对话内容导航">
      <div
        className="conversation-map-track"
        onMouseMove={(event) =>
          setHovered(nearestEntry(event.clientY, event.currentTarget))
        }
        onMouseLeave={() => setHovered(null)}
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            navigate(nearestEntry(event.clientY, event.currentTarget));
          }
        }}
      >
        {entries.map((entry, index) => (
          <button
            key={index}
            ref={(node) => {
              marks.current[index] = node;
            }}
            type="button"
            tabIndex={index === active ? 0 : -1}
            className={
              'conversation-map-mark ' +
              entry.kind +
              (index === hovered ? ' is-hovered' : '')
            }
            style={{ top: `${entry.top}%`, width: `${entry.width}%` }}
            aria-label={`${index + 1}/${entries.length} ${entry.kind === 'user' ? '我的消息' : 'Code Agent'}：${entry.title} ${entry.excerpt}`}
            aria-current={index === active ? 'location' : undefined}
            onFocus={() => setHovered(index)}
            onBlur={() => setHovered(null)}
            onKeyDown={(event) => onKeyDown(event, index)}
            onClick={() => navigate(index)}
          />
        ))}
      </div>
      {preview && (
        <div
          className="conversation-map-preview"
          style={{ top: `clamp(12px, ${preview.top}%, calc(100% - 172px))` }}
        >
          <strong>{preview.title}</strong>
          {preview.excerpt && <span>{preview.excerpt}</span>}
        </div>
      )}
    </nav>
  );
}
