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

  return (
    <article
      data-message-role={role}
      className={cn(
        'flex flex-col gap-1.5 border text-sm',
        isUser
          ? 'ml-auto w-fit max-w-[82%] rounded-2xl rounded-tr-sm border-primary bg-primary px-4 py-2.5 text-primary-foreground shadow-xs'
          : role === MessageRole.SYSTEM
            ? 'w-full rounded-lg border-warning/30 bg-warning-surface px-3.5 py-2.5 text-foreground'
            : 'mr-auto w-full rounded-xl border-border bg-surface px-4 py-3 text-foreground shadow-2xs',
        className,
      )}
      {...props}
    >
      {header ? (
        <div
          className={cn(
            'flex items-center justify-between gap-2 text-[11px]',
            isUser ? 'text-primary-foreground/75' : 'text-muted-foreground',
          )}
        >
          {header}
        </div>
      ) : null}
      <div className="min-w-0 break-words">{children}</div>
    </article>
  );
}
