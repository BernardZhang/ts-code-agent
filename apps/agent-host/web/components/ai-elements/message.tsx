import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '../../lib/utils.js';

export enum MessageRole {
  USER = 'user',
  ASSISTANT = 'assistant',
  SYSTEM = 'system',
}

export interface MessageProps extends HTMLAttributes<HTMLDivElement> {
  role: MessageRole;
  header?: ReactNode;
}

export function Message({
  role,
  header,
  className,
  children,
  ...props
}: MessageProps) {
  return (
    <article
      data-message-role={role}
      className={cn(
        'flex flex-col gap-1.5 rounded-lg border px-3.5 py-3 text-sm',
        role === MessageRole.USER
          ? 'border-accent/25 bg-surface-muted/70'
          : role === MessageRole.SYSTEM
            ? 'border-warning/30 bg-warning-surface'
            : 'border-border bg-surface',
        className,
      )}
      {...props}
    >
      {header ? (
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          {header}
        </div>
      ) : null}
      <div className="min-w-0 break-words">{children}</div>
    </article>
  );
}
