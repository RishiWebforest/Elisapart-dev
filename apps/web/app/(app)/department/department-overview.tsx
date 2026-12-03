'use client';
// DH-01 (build step 5, part 3; decision 10): what the built modules give a department head. Presence, illness and
// vacation join with steps 6 and 7.
import type { DepartmentOverview } from '@elisapart/core';
import { CalendarClock, MessageSquare } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { ListEmpty } from '@/components/admin/list-empty';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { SectionTabs } from '@/components/admin/section-tabs';
import { Alert } from '@/components/ui/alert';

export function DepartmentOverviewPage({ hotel, view }: { hotel: string | null; view: DepartmentOverview | null }) {
  const t = useTranslations('departmenthead');
  const tNav = useTranslations('nav');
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
                <ul className="mt-1 grid gap-1 sm:grid-cols-2">
                  {department.today.map((shift) => (
                    <li key={`${shift.employeeId}-${shift.startTime}`} className="text-sm">
                      {shift.name} ·{' '}
                      <span className="tabular-nums">
                        {shift.startTime}–{shift.endTime}
                      </span>
                      {shift.shiftModelName ? <span className="text-fg-muted"> · {shift.shiftModelName}</span> : null}
                    </li>
                  ))}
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
