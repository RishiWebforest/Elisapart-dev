'use client';
// Home's "Open actions" for shift changes (build step 5, part 2; decision 8): the person's changes waiting for
// confirmation, earliest deadline first, each opening its shift (EMP-03). Nothing open: nothing shown.
import type { ShiftChangeView } from '@elisapart/core';
import { CalendarClock } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { formatDateTime } from '@/lib/format';

export function ShiftChangeActions({ changes }: { changes: ShiftChangeView[] }) {
  const t = useTranslations('myroster');
  const locale = useLocale();
  const dayMonth = new Intl.DateTimeFormat(locale, { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' });
  if (changes.length === 0) return null;
  return (
    <section className="flex flex-col gap-2" data-shift-change-actions>
      <h2 className="text-base font-semibold">{t('open-shift-changes', { count: changes.length })}</h2>
      <ul className="flex flex-col gap-2">
        {changes.map((change) => (
          <li key={change.id}>
            <Link
              href={`/roster/shift/${change.key}`}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border bg-surface px-4 py-3 hover:bg-muted"
            >
              <CalendarClock aria-hidden className="size-5 text-fg-brand" />
              <span className="min-w-0 flex-1 basis-48 font-medium">
                {t('confirm-change-on', { day: dayMonth.format(new Date(`${change.day}T00:00:00Z`)) })}
              </span>
              {change.deadlineAt ? (
                <span
                  className={`rounded-full px-2 py-0.5 text-xs font-medium ${change.state === 'EXPIRED' ? 'bg-status-warning-bg text-status-warning-fg' : 'bg-muted text-fg-muted'}`}
                >
                  {change.state === 'EXPIRED'
                    ? t('deadline-passed', { date: formatDateTime(new Date(change.deadlineAt)) })
                    : t('deadline', { date: formatDateTime(new Date(change.deadlineAt)) })}
                </span>
              ) : null}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
