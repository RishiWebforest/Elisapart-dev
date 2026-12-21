'use client';
// The printed week (R-18): one table per department, people by name, the seven days; no notes. "Print" opens the
// browser's dialog (A4 landscape); on paper the buttons disappear.
import type { HolidayInCalendar, RosterPrint } from '@elisapart/core';
import { Printer } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { HOLIDAY_TINT, HolidayNote, HolidayTag, holidaysByDay, isStatutoryDay } from '@/components/roster/holidays';
import { Button } from '@/components/ui/button';
import { formatDateTime } from '@/lib/format';

export function PrintView({ view, holidays = [] }: { view: RosterPrint | null; holidays?: HolidayInCalendar[] }) {
  const t = useTranslations('rosterprint');
  const holidayDays = holidaysByDay(holidays);
  const locale = useLocale();
  const asDate = (day: string) => new Date(`${day}T00:00:00Z`);
  const head = new Intl.DateTimeFormat(locale, { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' });
  if (!view) return <p className="p-8">{t('choose-hotel')}</p>;
  return (
    <div className="mx-auto max-w-[297mm] p-6 print:p-0" data-roster-print>
      <style>{'@page { size: A4 landscape; margin: 10mm; }'}</style>
      <div className="mb-4 flex flex-wrap items-center gap-3 print:hidden">
        <Link href={`/admin/roster?week=${view.weekStart}`} className="text-sm text-fg-brand underline">
          {t('back')}
        </Link>
        <Button className="ms-auto" onClick={() => window.print()} data-print>
          <Printer aria-hidden />
          {t('print')}
        </Button>
      </div>
      <h1 className="text-xl font-semibold">{t('heading', { hotel: view.hotelName, week: view.isoWeek })}</h1>
      <p className="mb-4 text-sm text-fg-muted">
        {view.version
          ? t('version', { version: view.version.versionNo, date: formatDateTime(new Date(view.version.publishedAt)) })
          : t('not-published')}
      </p>
      {/* U-3 exception: a page for paper, one short table per department; nothing scrolls. */}
      {view.departments.map((department) => (
        <table key={department.id} className="mb-6 w-full border-collapse text-xs break-inside-avoid">
          <caption className="mb-1 text-start text-sm font-semibold">{department.name}</caption>
          <thead>
            <tr>
              <th scope="col" className="w-40 border border-border p-1 text-start">
                {t('person')}
              </th>
              {view.days.map((day) => (
                <th
                  key={day}
                  scope="col"
                  className={`border border-border p-1 text-start ${isStatutoryDay(holidayDays, day) ? HOLIDAY_TINT : ''}`}
                >
                  {head.format(asDate(day))}
                  <HolidayTag days={holidayDays} day={day} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {department.people.map((person) => (
              <tr key={person.employeeId}>
                <th scope="row" className="border border-border p-1 text-start font-normal">
                  {person.name}
                </th>
                {person.days.map((shifts, index) => (
                  <td
                    key={index}
                    className={`border border-border p-1 align-top tabular-nums ${isStatutoryDay(holidayDays, view.days[index] ?? '') ? HOLIDAY_TINT : ''}`}
                  >
                    {shifts.map((shift, i) => (
                      <span key={i} className="block">
                        {shift.startTime}–{shift.endTime}
                        {shift.endsNextDay ? '+1' : ''}
                        {shift.shiftModelName ? ` ${shift.shiftModelName}` : ''}
                      </span>
                    ))}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ))}
      <HolidayNote list={holidays} />
    </div>
  );
}
