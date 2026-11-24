'use client';
// UI rule U-4: a table row that opens something opens from anywhere in the row, shades on hover and ends
// with an arrow (`RowArrow`); a row that opens nothing has no arrow. The first cell keeps a real link or
// button with the same target, so the keyboard, screen readers and ⌘/Ctrl-click (new tab) work as
// before. A click on another control in the row, or one that ends a text selection, does not open.
import { ChevronRight } from 'lucide-react';
import { useRouter } from 'next/navigation';
import type { MouseEvent, ReactNode } from 'react';
import { cn } from '@/lib/cn';

type Target = { href: string; onOpen?: never } | { onOpen: () => void; href?: never };

export function ClickableRow({ children, className, ...target }: Target & { children: ReactNode; className?: string }) {
  const router = useRouter();
  const open = (event: MouseEvent<HTMLTableRowElement>) => {
    if ((event.target as HTMLElement).closest('a, button, input, select, textarea, label, summary')) return;
    if (window.getSelection()?.toString()) return;
    if (target.onOpen) return target.onOpen();
    if (event.metaKey || event.ctrlKey) window.open(target.href, '_blank', 'noopener');
    else router.push(target.href);
  };
  return (
    <tr onClick={open} className={cn('cursor-pointer border-t border-border hover:bg-muted', className)}>
      {children}
    </tr>
  );
}

/** The arrow at the end of a clickable row, in its own narrow cell. */
export function RowArrow() {
  return (
    <td className="w-8 px-1 py-3">
      <ChevronRight aria-hidden className="size-4 text-fg-muted rtl:rotate-180" />
    </td>
  );
}
