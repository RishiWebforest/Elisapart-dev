// UI rule U-6 (design: ListState · ListEmpty): what the main list of a screen shows when it has no
// rows. An icon that fits the list, one sentence, a second line where it helps and at most one action
// (an outlined small button or link). The headings of an empty table are not shown.
import { Inbox, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export function ListEmpty({
  icon: Icon = Inbox,
  title,
  text,
  action,
  on = 'card',
}: {
  /** Swapped per list: a check for "nothing to do", a search for "no match", the list's own icon otherwise. */
  icon?: LucideIcon;
  title: string;
  text?: string;
  action?: ReactNode;
  /** Where the list sits: in a card (the default; this fills it) or straight on the page (this is a card of its own). */
  on?: 'card' | 'page';
}) {
  return (
    <div
      data-list-empty
      className={cn(
        'flex flex-col items-center gap-3 px-4 py-8 text-center md:py-12',
        on === 'page' && 'rounded-lg border border-border bg-surface',
      )}
    >
      <Icon aria-hidden strokeWidth={1.5} className="size-8 text-fg-muted" />
      <div className="flex max-w-[32rem] flex-col gap-1">
        <p className="text-sm font-medium">{title}</p>
        {text ? <p className="text-sm text-fg-muted">{text}</p> : null}
      </div>
      {action}
    </div>
  );
}
