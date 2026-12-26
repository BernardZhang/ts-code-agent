import { Check, Copy } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { cn } from '../../lib/utils.js';

export interface CodeBlockProps {
  title?: string;
  language?: string;
  actions?: ReactNode;
  copyable?: boolean;
  copyText?: string;
  children: ReactNode;
  className?: string;
}

export function CodeBlock({
  title,
  language,
  actions,
  copyable = true,
  copyText,
  children,
  className,
}: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const resolvedCopyText =
    copyText ?? (typeof children === 'string' ? children : null);
  const showCopy = copyable && resolvedCopyText !== null;

  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);

  async function handleCopy() {
    if (resolvedCopyText === null) {
      return;
    }
    try {
      await navigator.clipboard?.writeText(resolvedCopyText);
      setCopied(true);
    } catch {
      // Clipboard API may be unavailable in restricted contexts.
    }
  }

  return (
    <div
      className={cn(
        'overflow-hidden rounded-lg border border-border bg-surface',
        className,
      )}
    >
      {title || language || actions || showCopy ? (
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
          {actions || showCopy ? (
            <div className="flex shrink-0 items-center gap-1">
              {actions}
              {showCopy ? (
                <button
                  type="button"
                  aria-label={copied ? '已复制代码' : '复制代码'}
                  onClick={() => void handleCopy()}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
                >
                  {copied ? (
                    <>
                      <Check
                        aria-hidden="true"
                        className="h-3 w-3 text-success"
                      />
                      <span>已复制</span>
                    </>
                  ) : (
                    <>
                      <Copy aria-hidden="true" className="h-3 w-3" />
                      <span>复制</span>
                    </>
                  )}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      <pre className="m-0 overflow-x-auto p-3 font-mono text-xs leading-relaxed text-foreground">
        <code>{children}</code>
      </pre>
    </div>
  );
}
