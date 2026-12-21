// The holidays on the roster's grids (build step 6, part 4, slice 4c-3; T-45, frame ADM-02 holiday 184:4696): a
// statutory holiday tints its day's column and is named "Feiertag" in the day's head; a hotel's own day is named
// "Hotel" without a tint (information only, D-3). Below the grid, one line per holiday of the week: the statutory
// ones say "gesetzlicher Feiertag (<Bundesland>)" and that shifts are possible. The counting of required workdays and
// the holiday-shift mark come with steps 7 and 8.
import type { HolidayInCalendar } from '@elisapart/core';
import { Info } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { formatDay } from '@/lib/format';

/** The background of a statutory holiday's column, head and cells. */
export const HOLIDAY_TINT = 'bg-status-warning-bg';

/** The holidays of one hotel by day (YYYY-MM-DD). */
export function holidaysByDay(list: readonly HolidayInCalendar[] | undefined): Map<string, HolidayInCalendar[]> {
  const days = new Map<string, HolidayInCalendar[]>();
  for (const holiday of list ?? []) days.set(holiday.date, [...(days.get(holiday.date) ?? []), holiday]);
  return days;
}

export const isStatutoryDay = (days: Map<string, HolidayInCalendar[]>, day: string) =>
  (days.get(day) ?? []).some((holiday) => holiday.kind === 'STATUTORY');

/** The short word under a day's head: "Feiertag", or "Hotel" for the hotel's own day. */
export function HolidayTag({ days, day }: { days: Map<string, HolidayInCalendar[]>; day: string }) {
  const t = useTranslations('holidays');
  const on = days.get(day) ?? [];
  if (on.length === 0) return null;
  const statutory = on.some((holiday) => holiday.kind === 'STATUTORY');
  return (
    <span data-holiday-tag={statutory ? 'statutory' : 'hotel'} className="block text-xs font-normal text-fg-muted">
      {statutory ? t('tag-statutory') : t('tag-hotel')}
    </span>
  );
}

/** The note below a grid: each holiday of the shown days, in date order. Nothing without one. */
export function HolidayNote({ list }: { list: readonly HolidayInCalendar[] | undefined }) {
  const t = useTranslations('holidays');
  if (!list || list.length === 0) return null;
  const name = (holiday: HolidayInCalendar) =>
    holiday.kind === 'STATUTORY' ? t(holiday.key) : holiday.halfDay ? t('half-day-name', { name: holiday.name }) : holiday.name;
  const region = (code: string) => t(`region-${code.toLowerCase()}` as never);
  return (
    <ul data-holiday-note className="flex flex-col gap-2 rounded-md border border-border bg-surface p-4 text-sm">
      {list.map((holiday) => (
        <li key={`${holiday.date}-${holiday.kind}`} className="flex gap-3">
          <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted" />
          <div>
            <p className="font-medium">
              {holiday.kind === 'STATUTORY'
                ? t('note-statutory', { name: name(holiday), date: formatDay(holiday.date), region: region(holiday.region) })
                : t('note-hotel', { name: name(holiday), date: formatDay(holiday.date) })}
            </p>
            <p className="text-fg-muted">{holiday.kind === 'STATUTORY' ? t('note-statutory-text') : t('note-hotel-text')}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}
