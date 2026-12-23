import type { ReactNode } from 'react';
import { cn } from '../../lib/utils.js';

export interface CodeBlockProps {
  title?: string;
  language?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}

export function CodeBlock({
  title,
  language,
  actions,
  children,
  className,
}: CodeBlockProps) {
  return (
    <div
      className={cn(
        'overflow-hidden rounded-lg border border-border bg-surface',
        className,
      )}
    >
      {title || language || actions ? (
        <div className="flex items-center justify-between gap-2 border-b border-border bg-surface-subtle px-3 py-1.5 text-xs text-muted-foreground">
          <div className="flex min-w-0 items-center gap-2">
            {title ? (
              <span className="truncate font-mono text-foreground">
                {title}
              </span>
            ) : null}
            {language ? (
              <span className="rounded bg-surface-muted px-1.5 py-0.5 font-mono text-[11px]">
                {language}
              </span>
            ) : null}
          </div>
          {actions ? (
            <div className="flex items-center gap-1">{actions}</div>
          ) : null}
        </div>
      ) : null}
      <pre className="m-0 overflow-x-auto p-3 font-mono text-xs leading-relaxed text-foreground">
        <code>{children}</code>
      </pre>
    </div>
  );
}
