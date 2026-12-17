'use client';
// DH-01 (build step 5, part 3; decision 10; frame 286:655): what the built modules give a department head. Step 6,
// part 2 (T-31): today's people carry their live status, with the out-of-house note and return where the head may see
// them (their departments, OQ-62); illness and vacation join with step 7.
import type { DepartmentOverview, LiveRow } from '@elisapart/core';
import { CalendarClock, MessageSquare, UserRound } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { ListEmpty } from '@/components/admin/list-empty';
import { ListRow } from '@/components/admin/list-row';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { SectionTabs } from '@/components/admin/section-tabs';
import { Alert } from '@/components/ui/alert';
import { formatTime } from '@/lib/format';

const clock = (value: Date | string) => formatTime(new Date(value));

export function DepartmentOverviewPage({
  hotel,
  view,
  live = [],
}: {
  hotel: string | null;
  view: DepartmentOverview | null;
  /** T-31: the live status of today's people who are in service (none where the time clock is not used). */
  live?: LiveRow[];
}) {
  const t = useTranslations('departmenthead');
  const tNav = useTranslations('nav');
  const liveOf = new Map(live.map((row) => [row.employeeId, row]));
  // "Im Dienst seit 07:58", "Außer Haus seit 09:35 (Metro), zurück gegen 11:30" (frame 286:655).
  const liveLine = (row: LiveRow | undefined): string | null => {
    if (!row) return null;
    const since = clock(row.sinceAt);
    if (row.status === 'PAUSE') return t('live-pause', { time: since });
    if (row.status === 'TEMPORARY') return t('live-temporary', { label: row.label ?? '', time: since });
    if (row.status === 'HOME_OFFICE') return t('live-home-office', { time: since });
    if (row.status !== 'OUT_OF_HOUSE') return t('live-in-service', { time: since });
    const away = row.note ? t('live-out-of-house-note', { time: since, note: row.note }) : t('live-out-of-house', { time: since });
    return row.expectedReturnAt ? `${away}, ${t('live-return', { time: clock(row.expectedReturnAt) })}` : away;
  };
  const locale = useLocale();
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  const tabs = [
    { href: '/department', label: t('overview') },
    { href: '/department/roster-draft', label: t('draft') },
  ];
  if (!view)
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title={tNav('department')} />
        <Alert tone="info" title={t('no-department')} />
      </div>
    );
  const monday = new Date(`${view.today}T00:00:00Z`);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  const days = Array.from({ length: 7 }, (_, i) => new Date(monday.getTime() + i * 86_400_000));
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={tNav('department')} subtitle={t('subtitle', { hotel: hotel ?? '', count: view.departments.length })} />
      <SectionTabs label={tNav('department')} tabs={tabs} current="/department" />
      {view.drafts.length > 0 ? (
        <section className="flex flex-col gap-2" data-drafts>
          <h2 className="text-base font-semibold">{t('drafts-waiting')}</h2>
          <ul className="flex flex-col gap-2">
            {view.drafts.map((draft) => (
              <li key={draft.weekStart}>
                <Link
                  href={`/department/roster-draft?week=${draft.weekStart}`}
                  className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface px-4 py-3 hover:bg-muted"
                >
                  <CalendarClock className="size-5 text-fg-brand" aria-hidden />
                  <span className="flex-1 font-medium">{t('draft-week', { week: draft.isoWeek, count: draft.shifts })}</span>
                  {draft.published ? <span className="text-xs text-fg-muted">{t('changes-to-published')}</span> : null}
                  {draft.comments > 0 ? (
                    <span className="inline-flex items-center gap-1 text-xs text-fg-muted">
                      <MessageSquare className="size-3.5" aria-hidden />
                      {draft.comments}
                    </span>
                  ) : null}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {view.departments.map((department) => (
        <Panel key={department.id}>
          <div className="flex flex-col gap-3" data-department={department.name}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-base font-semibold">{department.name}</h2>
              {department.openConfirmations > 0 ? (
                <span className="rounded-full bg-status-warning-bg px-2 py-0.5 text-xs text-status-warning-fg">
                  {t('open-confirmations', { count: department.openConfirmations })}
                </span>
              ) : null}
            </div>
            <div>
              <p className="text-sm font-medium">{t('today')}</p>
              {department.today.length === 0 ? (
                <ListEmpty icon={CalendarClock} title={t('nobody-today')} />
              ) : (
                <ul className="mt-2 flex flex-col gap-2">
                  {department.today.map((shift) => {
                    const planned = [shift.shiftModelName, `${shift.startTime}–${shift.endTime}`].filter(Boolean).join(' ');
                    const status = liveLine(liveOf.get(shift.employeeId));
                    return (
                      <ListRow
                        key={`${shift.employeeId}-${shift.startTime}`}
                        icon={<UserRound />}
                        title={shift.name}
                        meta={status ? `${status} · ${planned}` : planned}
                        data-today-row={shift.name}
                        data-live={liveOf.get(shift.employeeId)?.status}
                      />
                    );
                  })}
                </ul>
              )}
            </div>
            <div>
              <p className="text-sm font-medium">{t('this-week')}</p>
              <ul className="mt-1 grid grid-cols-7 gap-1 text-center text-xs">
                {department.week.map((count, index) => (
                  <li key={index} className="rounded-sm bg-muted px-1 py-2">
                    <span className="block text-fg-muted">{weekday.format(days[index] as Date)}</span>
                    <span className="text-base font-semibold tabular-nums">{count}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </Panel>
      ))}
      <p className="text-xs text-fg-muted">{t('later-note')}</p>
    </div>
  );
}
