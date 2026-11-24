'use client';
// UI rule U-3: the search, filters or tabs above a list stay in place under the top bar while the list
// scrolls (from tablet width up; on the phone they would cover too much of the screen). The band runs
// to the edges of the page area and has the page's background, so rows pass under it cleanly.
// `--shell-top` is the height of the fixed top (AppShell measures it); the band measures its own
// height as `--toolbar-height`, so a table's column headings stop right below it (`stickyHeadClass`).
import { useEffect, useRef, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

export function ListToolbar({ children, className }: { children: ReactNode; className?: string }) {
  const band = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = band.current;
    if (!element) return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => root.style.setProperty('--toolbar-height', `${element.offsetHeight}px`));
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--toolbar-height');
    };
  }, []);
  return (
    <div
      ref={band}
      data-list-toolbar
      className={cn('md:sticky md:top-[var(--shell-top,3.5rem)] md:z-10 md:-mx-8 md:-my-3 md:bg-canvas md:px-8 md:py-3', className)}
    >
      {children}
    </div>
  );
}

/**
 * U-3: the column headings of a table stay in place under the top bar and, where the page has one,
 * under the ListToolbar. For `<thead>`; the table must not sit in a box that scrolls sideways.
 */
export const stickyHeadClass =
  'bg-muted text-xs text-fg-muted md:sticky md:top-[calc(var(--shell-top,3.5rem)+var(--toolbar-height,0px))] md:z-[5]';
