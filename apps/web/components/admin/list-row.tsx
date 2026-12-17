// Design: ListRow (Figma 61:1461): an icon, a title, a meta line and the row's actions (ghost, small), the full width
// of its card. Put the rows in a `<ul className="flex flex-col gap-3">`.
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export function ListRow({
  icon,
  title,
  meta,
  badge,
  action,
  muted = false,
  ...data
}: {
  icon: ReactNode;
  title: string;
  meta?: string;
  /** A status beside the title (a replaced phone, for example). */
  badge?: ReactNode;
  action?: ReactNode;
  /** A row that is only history (no longer in use). */
  muted?: boolean;
} & Record<`data-${string}`, string | boolean | undefined>) {
  return (
    <li className="flex items-center gap-3 rounded-md border border-border bg-surface p-3" {...data}>
      <span aria-hidden className={cn('text-fg-muted [&_svg]:size-5', muted && 'opacity-60')}>
        {icon}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className={cn('flex flex-wrap items-center gap-2 text-sm font-medium', muted && 'text-fg-muted')}>
          {title}
          {badge}
        </p>
        {meta ? <p className="text-xs text-fg-muted">{meta}</p> : null}
      </div>
      {action ? <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">{action}</div> : null}
    </li>
  );
}
