// UI rule U-3: the search, filters or tabs above a list stay in place under the top bar while the list
// scrolls (from tablet width up; on the phone they would cover too much of the screen). The band runs
// to the edges of the page area and has the page's background, so rows pass under it cleanly.
// `--shell-top` is the height of the fixed top (AppShell measures it).
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export function ListToolbar({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      data-list-toolbar
      className={cn('md:sticky md:top-[var(--shell-top,3.5rem)] md:z-10 md:-mx-8 md:-my-3 md:bg-canvas md:px-8 md:py-3', className)}
    >
      {children}
    </div>
  );
}
