import type { ReactNode } from 'react';
import { cn } from '../lib/utils.js';

export enum SidebarDensity {
  STANDARD = 'standard',
  COMPACT = 'compact',
}

export interface WorkbenchLayoutProps {
  header: ReactNode;
  sidebar: ReactNode;
  main: ReactNode;
  density?: SidebarDensity;
}

export function WorkbenchLayout({
  header,
  sidebar,
  main,
  density = SidebarDensity.STANDARD,
}: WorkbenchLayoutProps) {
  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground">
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-surface px-4 py-2.5">
        {header}
      </header>
      <div
        className={cn(
          'grid min-h-0 flex-1 overflow-hidden',
          density === SidebarDensity.COMPACT
            ? 'grid-cols-[14rem_minmax(0,1fr)]'
            : 'grid-cols-[17.5rem_minmax(0,1fr)]',
        )}
      >
        <div className="min-h-0 overflow-hidden">{sidebar}</div>
        <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {main}
        </main>
      </div>
    </div>
  );
}
