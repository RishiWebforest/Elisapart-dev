'use client';
// UI rule U-9: how a list is sorted. A table's column heading is a link that sorts by that column and,
// pressed again, turns the order round; the arrow shows which column and which way. Cards have no
// headings, so a list shown as cards (every list on the phone, My Tasks on every width) gets the same
// choice as a dropdown. The order is part of the address (`sort`, a `-` in front for descending), and
// the server does the sorting (rule LS-1): the screen only names the column.
import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

const stateOf = (sort: string, name: string) => ({ active: sort === name || sort === `-${name}`, desc: sort.startsWith('-') });

/** The link inside a heading. `sort` is the list's current order, `name` this column's. */
export function SortLink({
  name,
  sort,
  href,
  children,
}: {
  name: string;
  sort: string;
  href: (sort: string) => string;
  children: ReactNode;
}) {
  const t = useTranslations('common');
  const { active, desc } = stateOf(sort, name);
  const Icon = active ? (desc ? ArrowDown : ArrowUp) : ChevronsUpDown;
  return (
    <Link
      href={href(active && !desc ? `-${name}` : name)}
      data-sort={name}
      title={active && !desc ? t('sort-descending') : t('sort-ascending')}
      className={cn('inline-flex items-center gap-1 rounded-sm hover:text-fg', active && 'text-fg')}
    >
      {children}
      <Icon aria-hidden className={cn('size-3.5 shrink-0', !active && 'opacity-50')} />
    </Link>
  );
}

/** A column heading that sorts. `also`: a second column the same cell holds (name and number). */
export function SortHeading({
  name,
  sort,
  href,
  children,
  also,
  className,
}: {
  name: string;
  sort: string;
  href: (sort: string) => string;
  children: ReactNode;
  also?: { name: string; label: ReactNode };
  className?: string;
}) {
  const here = [name, ...(also ? [also.name] : [])].map((column) => stateOf(sort, column)).find((state) => state.active);
  return (
    <th
      scope="col"
      aria-sort={here ? (here.desc ? 'descending' : 'ascending') : undefined}
      className={cn('px-3 py-2 text-start font-medium', className)}
    >
      <SortLink name={name} sort={sort} href={href}>
        {children}
      </SortLink>
      {also ? (
        <>
          {' · '}
          <SortLink name={also.name} sort={sort} href={href}>
            {also.label}
          </SortLink>
        </>
      ) : null}
    </th>
  );
}

/** The same choice for a list shown as cards: every column in both directions. */
export function SortSelect({
  sort,
  columns,
  onChange,
  className,
}: {
  sort: string;
  columns: readonly { name: string; label: string }[];
  onChange: (sort: string) => void;
  className?: string;
}) {
  const t = useTranslations('common');
  return (
    <label className={cn('flex items-center gap-2 text-sm text-fg-muted', className)}>
      <span className="whitespace-nowrap">{t('sort-by')}</span>
      <select
        className="h-11 min-w-0 flex-1 rounded-sm border border-border-control bg-surface px-3 text-sm text-fg md:h-[var(--control-height)] md:flex-none"
        value={sort}
        onChange={(event) => onChange(event.target.value)}
      >
        {columns.flatMap(({ name, label }) => [
          <option key={name} value={name}>
            {label} ↑
          </option>,
          <option key={`-${name}`} value={`-${name}`}>
            {label} ↓
          </option>,
        ])}
      </select>
    </label>
  );
}
