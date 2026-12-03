'use client';
// ADM-06 Roster confirmations (build step 5, part 2; R-11, R-12; TIME-07): per week, every change that needed
// confirmation with its state: open, deadline passed (not confirmed), confirmed, confirmed after the deadline, or
// replaced by a later publication. The admin calls the person and, if needed, changes the shift and publishes
// again: only that change gets a new deadline.
import type { AcknowledgmentFilter, AcknowledgmentsView, ConfirmationState } from '@elisapart/core';
import { AlertTriangle, CalendarDays, ChevronLeft, ChevronRight, ListChecks } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Badge, type BadgeTone } from '@/components/admin/badge';
import { selectClass } from '@/components/admin/form';
import { ListEmpty } from '@/components/admin/list-empty';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { RosterTabs } from '@/components/roster/roster-tabs';
import { Alert } from '@/components/ui/alert';
import { formatDateTime } from '@/lib/format';

const DAY_MS = 86_400_000;
const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const TONE: Record<ConfirmationState, BadgeTone> = {
  OPEN: 'info',
  EXPIRED: 'danger',
  CONFIRMED: 'success',
  CONFIRMED_LATE: 'warning',
  SUPERSEDED: 'neutral',
  LEFT: 'neutral',
  INFO: 'neutral',
};

const STATE_KEY = {
  OPEN: 'state-open',
  EXPIRED: 'state-expired',
  SUPERSEDED: 'state-superseded',
  LEFT: 'state-left',
  INFO: 'state-info',
  CONFIRMED: 'state-info',
  CONFIRMED_LATE: 'state-info',
} as const;

export function AcknowledgmentsPage({
  hotel,
  view,
  thisWeek,
  filter,
}: {
  hotel: { id: string; shortName: string } | null;
  view: AcknowledgmentsView | null;
  thisWeek: string;
  filter: AcknowledgmentFilter;
}) {
  const t = useTranslations('rosteracks');
  const locale = useLocale();
  const router = useRouter();
  const dayMonth = new Intl.DateTimeFormat(locale, { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' });
  const href = (week: string, next: AcknowledgmentFilter = filter) => {
    const params = new URLSearchParams();
    if (week !== thisWeek) params.set('week', week);
    if (next !== 'all') params.set('filter', next);
    const query = params.toString();
    return `/admin/roster/acknowledgments${query ? `?${query}` : ''}`;
  };
  const header = (
    <PageHeader
      title={t('title')}
      subtitle={
        view
          ? t('subtitle', {
              week: view.isoWeek,
              version: view.versions[0]?.versionNo ?? 0,
              expired: view.counts.expired,
              confirmed: view.counts.confirmed,
            })
          : t('choose-hotel')
      }
    />
  );
  if (!hotel || !view)
    return (
      <div className="flex flex-col gap-6">
        {header}
        <RosterTabs current="/admin/roster/acknowledgments" />
        <Alert tone="info" title={t('choose-hotel')} />
      </div>
    );
  const expired = view.rows.filter((row) => row.state === 'EXPIRED');
  const sideText = (side: AcknowledgmentsView['rows'][number]['before']) =>
    side ? `${side.shiftModelName ? `${side.shiftModelName} ` : ''}${side.startTime}–${side.endTime}` : '–';
  const change = (row: AcknowledgmentsView['rows'][number]) =>
    row.kind === 'ADDED'
      ? t('added', { after: sideText(row.after) })
      : row.kind === 'REMOVED'
        ? t('removed', { before: sideText(row.before) })
        : `${sideText(row.before)} → ${sideText(row.after)}`;
  return (
    <div className="flex flex-col gap-6">
      {header}
      <RosterTabs current="/admin/roster/acknowledgments" />
      <div className="flex flex-wrap items-center gap-3">
        <nav aria-label={t('week-navigation')} className="flex items-center gap-1">
          <Link
            href={href(addDays(view.weekStart, -7))}
            aria-label={t('previous-week')}
            className="inline-flex size-11 items-center justify-center rounded-sm border border-border hover:bg-muted md:size-9"
          >
            <ChevronLeft className="size-5" aria-hidden />
          </Link>
          <Link
            href={href(thisWeek)}
            className="inline-flex h-11 items-center gap-2 rounded-sm border border-border px-3 text-sm hover:bg-muted md:h-9"
          >
            <CalendarDays className="size-4" aria-hidden />
            {t('this-week')}
          </Link>
          <Link
            href={href(addDays(view.weekStart, 7))}
            aria-label={t('next-week')}
            className="inline-flex size-11 items-center justify-center rounded-sm border border-border hover:bg-muted md:size-9"
          >
            <ChevronRight className="size-5" aria-hidden />
          </Link>
        </nav>
        <p className="text-sm font-medium">{t('week-label', { week: view.isoWeek })}</p>
        <div className="ms-auto w-full sm:w-56">
          <label htmlFor="acks-filter" className="sr-only">
            {t('filter')}
          </label>
          <select
            id="acks-filter"
            className={selectClass}
            value={filter}
            onChange={(e) => router.push(href(view.weekStart, e.target.value as AcknowledgmentFilter))}
          >
            {(['all', 'open', 'expired', 'confirmed'] as const).map((key) => (
              <option key={key} value={key}>
                {t(`filter-${key}`)}
              </option>
            ))}
          </select>
        </div>
      </div>
      {expired.map((row) => (
        <Alert key={row.id} tone="warning" title={t('expired-title', { name: row.name })}>
          {t('expired-text', {
            day: dayMonth.format(new Date(`${row.day}T00:00:00Z`)),
            change: change(row),
            version: row.versionNo,
            deadline: row.deadlineAt ? formatDateTime(new Date(row.deadlineAt)) : '',
          })}
        </Alert>
      ))}
      <div className="grid gap-3 sm:grid-cols-3" data-ack-counts>
        {(
          [
            ['open', view.counts.open],
            ['expired', view.counts.expired],
            ['confirmed', view.counts.confirmed],
          ] as const
        ).map(([key, count]) => (
          <div key={key} className="rounded-lg border border-border bg-surface p-4">
            <p className="text-sm text-fg-muted">{t(`count-${key}`)}</p>
            <p className="text-2xl font-semibold tabular-nums">{count}</p>
          </div>
        ))}
      </div>
      <Panel>
        {view.rows.length === 0 ? (
          <ListEmpty icon={ListChecks} title={view.versions.length === 0 ? t('not-published') : t('none')} />
        ) : (
          <ul className="flex flex-col" data-ack-rows>
            {view.rows.map((row) => (
              <li
                key={row.id}
                className="grid gap-1 border-t border-border py-3 first:border-t-0 sm:grid-cols-[1.4fr_1.2fr_1fr_auto] sm:items-center sm:gap-4"
                data-ack-row={row.name}
              >
                <p className="font-medium">
                  {row.name} · {dayMonth.format(new Date(`${row.day}T00:00:00Z`))}
                </p>
                <p className="text-sm">{change(row)}</p>
                <p className="text-sm text-fg-muted">
                  {row.deadlineAt ? t('deadline', { date: formatDateTime(new Date(row.deadlineAt)) }) : '–'}
                  {row.reminderSentAt ? (
                    <span className="block text-xs">{t('reminded', { date: formatDateTime(new Date(row.reminderSentAt)) })}</span>
                  ) : null}
                </p>
                <span className="flex items-center gap-1">
                  {row.state === 'EXPIRED' ? <AlertTriangle className="size-4 text-status-danger-fg" aria-hidden /> : null}
                  <Badge tone={TONE[row.state]}>
                    {row.state === 'CONFIRMED'
                      ? t('state-confirmed', { date: row.acknowledgedAt ? formatDateTime(new Date(row.acknowledgedAt)) : '' })
                      : row.state === 'CONFIRMED_LATE'
                        ? t('state-confirmed-late', { date: row.acknowledgedAt ? formatDateTime(new Date(row.acknowledgedAt)) : '' })
                        : t(STATE_KEY[row.state])}
                  </Badge>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <p className="text-xs text-fg-muted">
        {t('rule-note')}{' '}
        {view.deadline
          ? view.deadline.mode === 'HOURS_BEFORE_SHIFT'
            ? t('rule-hours', { hours: view.deadline.hours ?? 0 })
            : t('rule-start')
          : null}
      </p>
      <p>
        <Link href={`/admin/roster?week=${view.weekStart}`} className="text-sm text-fg-brand underline">
          {t('change-and-publish')}
        </Link>
      </p>
    </div>
  );
}
