import type { ReactNode } from 'react';
import { cn } from '../../lib/utils.js';

export interface CollapsibleProps {
  open: boolean;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
}

export function Collapsible({
  open,
  children,
  className,
  contentClassName,
}: CollapsibleProps) {
  return (
    <div
      data-open={open ? 'true' : 'false'}
      aria-hidden={!open}
      inert={!open}
      className={cn('collapsible-panel', className)}
    >
      <div className={cn('collapsible-panel-inner', contentClassName)}>
        {children}
      </div>
    </div>
  );
}
