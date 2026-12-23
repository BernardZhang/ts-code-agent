import { X } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useId,
  useRef,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { cn } from '../../lib/utils.js';

interface TabsContextValue {
  baseId: string;
  value: string;
  onValueChange: (value: string) => void;
  registerTab: (value: string, el: HTMLButtonElement | null) => void;
  moveFocus: (
    currentValue: string,
    direction: -1 | 1 | 'first' | 'last',
  ) => void;
}

const TabsContext = createContext<TabsContextValue | null>(null);

export interface TabsProps extends HTMLAttributes<HTMLDivElement> {
  value: string;
  onValueChange: (value: string) => void;
}

export function Tabs({
  value,
  onValueChange,
  className,
  children,
  ...props
}: TabsProps) {
  const baseId = useId();
  const tabsRef = useRef<Map<string, HTMLButtonElement>>(new Map());

  const registerTab = useCallback(
    (tabValue: string, el: HTMLButtonElement | null) => {
      if (el) {
        tabsRef.current.set(tabValue, el);
      } else {
        tabsRef.current.delete(tabValue);
      }
    },
    [],
  );

  const moveFocus = useCallback(
    (currentValue: string, direction: -1 | 1 | 'first' | 'last') => {
      const entries = [...tabsRef.current.entries()].filter(
        ([, el]) => !el.disabled,
      );
      if (entries.length === 0) {
        return;
      }
      const currentIdx = entries.findIndex(([key]) => key === currentValue);
      let nextIdx = 0;
      if (direction === 'first') {
        nextIdx = 0;
      } else if (direction === 'last') {
        nextIdx = entries.length - 1;
      } else if (currentIdx >= 0) {
        nextIdx = (currentIdx + direction + entries.length) % entries.length;
      }
      const target = entries[nextIdx];
      if (!target) {
        return;
      }
      target[1].focus();
      onValueChange(target[0]);
    },
    [onValueChange],
  );

  return (
    <TabsContext.Provider
      value={{ baseId, value, onValueChange, registerTab, moveFocus }}
    >
      <div className={cn('flex flex-col', className)} {...props}>
        {children}
      </div>
    </TabsContext.Provider>
  );
}

export function TabsList({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      role="tablist"
      className={cn(
        'flex items-center gap-1 overflow-x-auto border-b border-border bg-surface px-2',
        className,
      )}
      {...props}
    />
  );
}

export interface TabsTriggerProps extends HTMLAttributes<HTMLButtonElement> {
  value: string;
  disabled?: boolean;
  onClose?: () => void;
  closeLabel?: string;
  children: ReactNode;
}

export function TabsTrigger({
  value,
  disabled,
  onClose,
  closeLabel,
  className,
  children,
  ...props
}: TabsTriggerProps) {
  const context = useContext(TabsContext);
  if (!context) {
    throw new Error('TabsTrigger must be used within Tabs');
  }
  const active = context.value === value;
  const tabId = `${context.baseId}-tab-${encodeURIComponent(value)}`;
  const panelId = `${context.baseId}-panel-${encodeURIComponent(value)}`;

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      context.moveFocus(value, 1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      context.moveFocus(value, -1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      context.moveFocus(value, 'first');
    } else if (event.key === 'End') {
      event.preventDefault();
      context.moveFocus(value, 'last');
    }
  };

  const resolvedCloseLabel =
    closeLabel ?? (typeof children === 'string' ? `关闭 ${children}` : '关闭');

  return (
    <div className="inline-flex shrink-0 items-center">
      <button
        ref={(el) => context.registerTab(value, el)}
        id={tabId}
        role="tab"
        type="button"
        disabled={disabled}
        aria-selected={active}
        aria-controls={panelId}
        tabIndex={active ? 0 : -1}
        onClick={() => context.onValueChange(value)}
        onKeyDown={handleKeyDown}
        className={cn(
          'inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
          active
            ? 'border-accent text-foreground'
            : 'border-transparent text-muted-foreground hover:text-foreground',
          className,
        )}
        {...props}
      >
        {children}
      </button>
      {onClose ? (
        <button
          type="button"
          aria-label={resolvedCloseLabel}
          onClick={(event) => {
            event.stopPropagation();
            onClose();
          }}
          className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-surface-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
        >
          <X aria-hidden="true" className="h-3 w-3" />
        </button>
      ) : null}
    </div>
  );
}

export interface TabsContentProps extends HTMLAttributes<HTMLDivElement> {
  value: string;
}

export function TabsContent({
  value,
  className,
  children,
  ...props
}: TabsContentProps) {
  const context = useContext(TabsContext);
  if (!context) {
    throw new Error('TabsContent must be used within Tabs');
  }
  if (context.value !== value) {
    return null;
  }
  const tabId = `${context.baseId}-tab-${encodeURIComponent(value)}`;
  const panelId = `${context.baseId}-panel-${encodeURIComponent(value)}`;

  return (
    <div
      id={panelId}
      role="tabpanel"
      aria-labelledby={tabId}
      className={cn('min-h-0 flex-1', className)}
      {...props}
    >
      {children}
    </div>
  );
}
