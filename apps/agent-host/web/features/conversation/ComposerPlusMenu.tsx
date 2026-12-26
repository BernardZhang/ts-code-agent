import {
  AtSign,
  ListChecks,
  Plus,
  Target,
  type LucideIcon,
} from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { Badge } from '../../components/ui/index.js';

export enum ComposerMenuItemId {
  REFERENCE_FILE = 'reference_file',
  GOAL = 'goal',
  PLAN = 'plan',
}

export enum ComposerMenuActionKind {
  APPEND_TOKEN = 'append_token',
  PREPEND_PREFIX = 'prepend_prefix',
}

export interface ComposerMenuAction {
  readonly kind: ComposerMenuActionKind;
  readonly token: string;
}

export interface ComposerMenuItemConfig {
  readonly id: ComposerMenuItemId;
  readonly label: string;
  readonly description: string;
  readonly icon: LucideIcon;
  readonly badge?: string;
  readonly action: ComposerMenuAction;
}

export const COMPOSER_MENU_ITEMS: readonly ComposerMenuItemConfig[] = [
  {
    id: ComposerMenuItemId.REFERENCE_FILE,
    label: '引用文件（@）',
    description: '搜索并附加当前工作区文件作为上下文',
    icon: AtSign,
    action: {
      kind: ComposerMenuActionKind.APPEND_TOKEN,
      token: '@',
    },
  },
  {
    id: ComposerMenuItemId.GOAL,
    label: '目标（/goal）',
    description: '插入 /goal 前缀以明确任务目标',
    icon: Target,
    badge: '即将支持',
    action: {
      kind: ComposerMenuActionKind.PREPEND_PREFIX,
      token: '/goal ',
    },
  },
  {
    id: ComposerMenuItemId.PLAN,
    label: '计划（/plan）',
    description: '插入 /plan 前缀以规划执行步骤',
    icon: ListChecks,
    badge: '即将支持',
    action: {
      kind: ComposerMenuActionKind.PREPEND_PREFIX,
      token: '/plan ',
    },
  },
];

export function applyComposerMenuAction(
  currentText: string,
  action: ComposerMenuAction,
): string {
  if (action.kind === ComposerMenuActionKind.APPEND_TOKEN) {
    if (currentText.length === 0 || /\s$/u.test(currentText)) {
      return currentText + action.token;
    }
    return `${currentText} ${action.token}`;
  }
  const trimmedStart = currentText.trimStart();
  if (trimmedStart.startsWith(action.token)) {
    return currentText;
  }
  return `${action.token}${trimmedStart}`;
}

export interface ComposerPlusMenuProps {
  disabled?: boolean;
  onSelect: (item: ComposerMenuItemConfig) => void;
}

export function ComposerPlusMenu({
  disabled = false,
  onSelect,
}: ComposerPlusMenuProps) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (open) {
      itemRefs.current[activeIndex]?.focus();
    }
  }, [open, activeIndex]);

  const handleSelectItem = (item: ComposerMenuItemConfig) => {
    setOpen(false);
    onSelect(item);
  };

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const count = COMPOSER_MENU_ITEMS.length;
    if (count === 0) {
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % count);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((prev) => (prev - 1 + count) % count);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActiveIndex(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setActiveIndex(count - 1);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        title="添加文件及更多"
        aria-label="添加文件及更多"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setActiveIndex(0);
          setOpen((prev) => !prev);
        }}
        className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border bg-surface-subtle text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Plus aria-hidden="true" className="h-4 w-4" />
      </button>

      {open ? (
        <div
          role="menu"
          aria-label="添加文件及更多"
          onKeyDown={handleMenuKeyDown}
          className="absolute bottom-full left-0 z-30 mb-2 w-64 rounded-lg border border-border-strong bg-surface p-1 shadow-md"
        >
          {COMPOSER_MENU_ITEMS.map((item, index) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                ref={(node) => {
                  itemRefs.current[index] = node;
                }}
                type="button"
                role="menuitem"
                onClick={() => handleSelectItem(item)}
                onMouseEnter={() => setActiveIndex(index)}
                className="flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors hover:bg-surface-muted focus:bg-surface-muted focus:outline-none"
              >
                <Icon
                  aria-hidden="true"
                  className="mt-0.5 h-4 w-4 shrink-0 text-accent"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-medium text-foreground">
                      {item.label}
                    </span>
                    {item.badge ? (
                      <Badge
                        variant="outline"
                        className="px-1.5 py-0 text-[10px]"
                      >
                        {item.badge}
                      </Badge>
                    ) : null}
                  </div>
                  <p className="m-0 mt-0.5 text-[11px] text-muted-foreground">
                    {item.description}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
