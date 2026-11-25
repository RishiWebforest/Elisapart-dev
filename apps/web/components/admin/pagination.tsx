'use client';
// UI rule U-2: the one pager under every list that pages. "1–25 of 120", rows per page, first,
// previous, "page 2 of 5", next, last. A list loaded from the server gives `hrefFor`: each step is a
// link with its own address, so the browser's back button and a shared link land on the same page.
// A list already in the page (a record's history) gives `onChange` instead. Nothing shows for an empty list.
// From tablet width up it stays in sight at the bottom of the screen while the list is longer than the screen.
// On the phone it is two full rows: the range and the rows per page at the two ends, then the steps
// with the first two at the start, the last two at the end and "page 2 of 5" between them.
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { PAGE_SIZES } from '@/lib/paging';

export type PaginationProps = {
  page: number;
  limit: number;
  total: number;
  /** Where the list sits: in a card (the default; the pager is its last row) or straight on the page (the pager is a card of its own). */
  on?: 'card' | 'page';
} & (
  | {
      /** The address of a page of this list, with the list's filters kept. */
      hrefFor: (page: number, limit: number) => string;
      onChange?: never;
    }
  | { onChange: (page: number, limit: number) => void; hrefFor?: never }
);

export function Pagination({ page, limit, total, hrefFor, onChange, on = 'card' }: PaginationProps) {
  const t = useTranslations('common');
  const router = useRouter();
  if (total === 0) return null;
  const pages = Math.max(1, Math.ceil(total / limit));
  const current = Math.min(page, pages);
  const first = (current - 1) * limit + 1;
  const last = Math.min(total, current * limit);

  const step = (target: number, label: string, Icon: LucideIcon) => {
    const className = cn(buttonVariants({ variant: 'outline', size: 'small' }), 'w-9 px-0 [&_svg]:size-4');
    const icon = <Icon aria-hidden className="rtl:rotate-180" />;
    if (target < 1 || target > pages || target === current) {
      return (
        <span role="link" aria-disabled="true" aria-label={label} title={label} className={cn(className, 'pointer-events-none opacity-50')}>
          {icon}
        </span>
      );
    }
    if (onChange) {
      return (
        <button type="button" aria-label={label} title={label} className={className} onClick={() => onChange(target, limit)}>
          {icon}
        </button>
      );
    }
    return (
      <Link href={hrefFor(target, limit)} aria-label={label} title={label} className={className}>
        {icon}
      </Link>
    );
  };
  const resize = (size: number) => (onChange ? onChange(1, size) : router.push(hrefFor(1, size)));

  return (
    <div
      data-pager
      className={cn(
        // From tablet width up the pager stays at the bottom of the screen while the list runs on below
        // it, and settles at the end of the list once that is in view (U-2). On the phone it stays at the end.
        'flex flex-wrap items-center justify-between gap-3 text-sm md:sticky md:bottom-0 md:z-[5]',
        // In a card it is the card's last row; straight on the page it is a card of its own, like the rows above.
        on === 'card' ? 'md:border-t md:border-border md:bg-surface md:py-3' : 'rounded-lg border border-border bg-surface px-4 py-3',
      )}
    >
      <p className="text-fg-muted" aria-live="polite">
        {t('range-of', { first, last, total })}
      </p>
      {/* On the phone the two parts are rows of the pager itself; from tablet width up they are one group at its end. */}
      <div className="contents sm:flex sm:flex-wrap sm:items-center sm:gap-3">
        <label className="ms-auto flex items-center gap-2 text-fg-muted">
          {t('rows-per-page')}
          <select
            className="h-9 rounded-sm border border-border-control bg-surface ps-3 text-sm text-fg"
            value={limit}
            onChange={(e) => resize(Number(e.target.value))}
          >
            {PAGE_SIZES.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
        <nav aria-label={t('pagination')} className="flex w-full items-center gap-1 sm:w-auto">
          {step(1, t('first-page'), ChevronsLeft)}
          {step(current - 1, t('previous-page'), ChevronLeft)}
          <span className="flex-1 px-2 text-center whitespace-nowrap text-fg-muted sm:flex-none">
            {t('page-of', { page: current, pages })}
          </span>
          {step(current + 1, t('next-page'), ChevronRight)}
          {step(pages, t('last-page'), ChevronsRight)}
        </nav>
      </div>
    </div>
  );
}
