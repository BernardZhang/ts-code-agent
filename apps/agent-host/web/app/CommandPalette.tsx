import {
  MessageSquare,
  MessageSquarePlus,
  Moon,
  PanelLeft,
  Search,
  Sun,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
} from '../components/ui/index.js';
import { ThemeMode } from '../lib/theme.js';
import { cn } from '../lib/utils.js';

export enum CommandItemKind {
  ACTION = 'action',
  CONVERSATION = 'conversation',
}

export interface PaletteConversationItem {
  conversationId: string;
  projectId: string | null;
  projectName: string;
  title: string;
}

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conversations: readonly PaletteConversationItem[];
  theme: ThemeMode;
  onNewConversation: () => void;
  onSelectConversation: (
    conversationId: string,
    projectId: string | null,
  ) => void;
  onToggleSidebar: () => void;
  onToggleTheme: () => void;
}

interface PaletteEntry {
  id: string;
  kind: CommandItemKind;
  label: string;
  subtitle?: string;
  run: () => void;
}

export function CommandPalette({
  open,
  onOpenChange,
  conversations,
  theme,
  onNewConversation,
  onSelectConversation,
  onToggleSidebar,
  onToggleTheme,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setHighlight(0);
      queueMicrotask(() => inputRef.current?.focus());
    }
  }, [open]);

  const entries = useMemo<readonly PaletteEntry[]>(() => {
    const actions: PaletteEntry[] = [
      {
        id: 'action:new',
        kind: CommandItemKind.ACTION,
        label: '新建会话',
        subtitle: '在当前工作区开始新任务',
        run: onNewConversation,
      },
      {
        id: 'action:sidebar',
        kind: CommandItemKind.ACTION,
        label: '切换项目栏显示',
        subtitle: 'Cmd/Ctrl + B',
        run: onToggleSidebar,
      },
      {
        id: 'action:theme',
        kind: CommandItemKind.ACTION,
        label: theme === ThemeMode.DARK ? '切换为浅色主题' : '切换为深色主题',
        subtitle: '外观主题',
        run: onToggleTheme,
      },
    ];

    const convItems: PaletteEntry[] = conversations.map((c) => ({
      id: `conv:${c.conversationId}`,
      kind: CommandItemKind.CONVERSATION,
      label: c.title,
      subtitle: c.projectName,
      run: () => onSelectConversation(c.conversationId, c.projectId),
    }));

    const q = query.trim().toLowerCase();
    const all = [...actions, ...convItems];
    if (!q) {
      return all;
    }
    return all.filter(
      (entry) =>
        entry.label.toLowerCase().includes(q) ||
        (entry.subtitle?.toLowerCase().includes(q) ?? false),
    );
  }, [
    conversations,
    onNewConversation,
    onSelectConversation,
    onToggleSidebar,
    onToggleTheme,
    query,
    theme,
  ]);

  const safeHighlight =
    entries.length === 0 ? 0 : Math.min(highlight, entries.length - 1);

  function execute(entry: PaletteEntry) {
    onOpenChange(false);
    entry.run();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-label="快捷命令面板" className="max-w-md">
        <DialogHeader>
          <DialogTitle className="text-sm">快捷跳转与命令</DialogTitle>
        </DialogHeader>
        <div className="relative flex items-center">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-muted-foreground"
          />
          <Input
            ref={inputRef}
            aria-label="搜索命令或会话"
            value={query}
            placeholder="搜索会话标题或快捷命令…"
            className="pl-8 text-xs"
            onChange={(event) => {
              setQuery(event.target.value);
              setHighlight(0);
            }}
            onKeyDown={(event) => {
              if (entries.length === 0) {
                return;
              }
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                setHighlight(
                  (safeHighlight +
                    entries.length +
                    (event.key === 'ArrowDown' ? 1 : -1)) %
                    entries.length,
                );
              } else if (event.key === 'Enter') {
                event.preventDefault();
                const target = entries[safeHighlight];
                if (target) {
                  execute(target);
                }
              }
            }}
          />
        </div>
        <div
          role="listbox"
          aria-label="命令与会话列表"
          className="max-h-72 space-y-0.5 overflow-y-auto"
        >
          {entries.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">
              未找到匹配的命令或会话
            </p>
          ) : (
            entries.map((entry, idx) => (
              <button
                key={entry.id}
                type="button"
                role="option"
                aria-selected={idx === safeHighlight}
                onClick={() => execute(entry)}
                className={cn(
                  'flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors',
                  idx === safeHighlight
                    ? 'bg-surface-muted text-foreground'
                    : 'text-foreground hover:bg-surface-subtle',
                )}
              >
                <span className="flex min-w-0 items-center gap-2">
                  {entry.id === 'action:new' ? (
                    <MessageSquarePlus
                      aria-hidden="true"
                      className="h-3.5 w-3.5 shrink-0 text-accent"
                    />
                  ) : entry.id === 'action:sidebar' ? (
                    <PanelLeft
                      aria-hidden="true"
                      className="h-3.5 w-3.5 shrink-0 text-accent"
                    />
                  ) : entry.id === 'action:theme' ? (
                    theme === ThemeMode.DARK ? (
                      <Sun
                        aria-hidden="true"
                        className="h-3.5 w-3.5 shrink-0 text-accent"
                      />
                    ) : (
                      <Moon
                        aria-hidden="true"
                        className="h-3.5 w-3.5 shrink-0 text-accent"
                      />
                    )
                  ) : (
                    <MessageSquare
                      aria-hidden="true"
                      className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                    />
                  )}
                  <span className="truncate font-medium">{entry.label}</span>
                </span>
                {entry.subtitle ? (
                  <span className="shrink-0 text-[11px] text-muted-foreground">
                    {entry.subtitle}
                  </span>
                ) : null}
              </button>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
