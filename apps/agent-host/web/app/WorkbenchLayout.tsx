import type { ReactNode } from 'react';

export interface WorkbenchLayoutProps {
  header: ReactNode;
  leftPane?: ReactNode;
  centerPane: ReactNode;
  explorerPane?: ReactNode;
  reviewPane?: ReactNode;
}

export function WorkbenchLayout({
  header,
  leftPane,
  centerPane,
  explorerPane,
  reviewPane,
}: WorkbenchLayoutProps) {
  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground">
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-surface px-4 py-2.5">
        {header}
      </header>
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {leftPane ? (
          <div className="w-68 shrink-0 overflow-hidden">{leftPane}</div>
        ) : null}
        <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {centerPane}
        </main>
        {explorerPane ? (
          <div className="flex min-h-0 w-[40%] min-w-80 max-w-2xl shrink-0 flex-col overflow-hidden border-l border-border">
            {explorerPane}
          </div>
        ) : null}
        {reviewPane ? (
          <div className="flex min-h-0 w-88 shrink-0 flex-col overflow-hidden border-l border-border bg-surface">
            {reviewPane}
          </div>
        ) : null}
      </div>
    </div>
  );
}
