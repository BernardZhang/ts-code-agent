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
  const isUser = role === MessageRole.USER;
  const isSystem = role === MessageRole.SYSTEM;

  return (
    <article
      data-message-role={role}
      className={cn(
        'flex flex-col gap-1.5 text-sm',
        isUser
          ? 'w-full rounded-xl border border-border bg-surface px-4 py-2.5 text-foreground shadow-2xs'
          : isSystem
            ? 'w-full rounded-lg border border-warning/30 bg-warning-surface px-3.5 py-2.5 text-foreground'
            : 'w-full px-1 py-1 text-foreground',
        className,
      )}
      {...props}
    >
      {header ? (
        <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
          {header}
        </div>
      ) : null}
      <div className="min-w-0 break-words">{children}</div>
    </article>
  );
}
