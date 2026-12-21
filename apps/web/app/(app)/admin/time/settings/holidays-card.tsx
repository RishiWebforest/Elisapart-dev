'use client';
// ADM-18's card "Feiertage" (frame 208:36056, mobile 208:36726; build step 6, part 4, T-27, T-44, D-2, D-3): the
// statutory holidays of the hotel's federal state for the year (worked out by the portal, Sundays included) and the
// hotel's own days (information only), in date order. Who may change the hotel's settings adds, changes and switches
// its own days in a sheet. A year switch looks one year back and two ahead.
import type { HolidayYear, HotelHoliday } from '@elisapart/core';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Badge } from '@/components/admin/badge';
import { checkClass, SheetFooter } from '@/components/admin/form';
import { ListRow } from '@/components/admin/list-row';
import { Panel } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { Alert } from '@/components/ui/alert';
import { Button, buttonVariants } from '@/components/ui/button';
import { DateField } from '@/components/ui/date-field';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { api, ApiError } from '@/lib/api';
import { newId } from '@/lib/ids';

interface Line {
  date: string;
  name: string;
  /** The hotel's own day (null: a statutory one). */
  own: HotelHoliday | null;
}

interface Form {
  date: string;
  name: string;
  halfDay: boolean;
}

export function HolidaysCard({
  hotel,
  holidays,
  mayEdit,
  years,
}: {
  hotel: { id: string; name: string };
  holidays: HolidayYear;
  mayEdit: boolean;
  years: { first: number; last: number };
}) {
  const t = useTranslations('timesettings');
  const tHoliday = useTranslations('holidays');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const router = useRouter();
  const [editing, setEditing] = useState<{ id: string; day: HotelHoliday | null } | null>(null);
  const [form, setForm] = useState<Form>({ date: '', name: '', halfDay: false });
  const [errors, setErrors] = useState<{ date?: string; name?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);

  const region = holidays.region ? tHoliday(`region-${holidays.region.toLowerCase()}` as never) : null;
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
  const dayText = (date: string) => weekday.format(new Date(`${date}T00:00:00Z`));
  const lines: Line[] = [
    ...holidays.statutory.map((day) => ({ date: day.date, name: tHoliday(day.key), own: null })),
    ...holidays.own.map((day) => ({ date: day.date, name: day.halfDay ? t('half-day-name', { name: day.name }) : day.name, own: day })),
  ].sort((a, b) => a.date.localeCompare(b.date) || (a.own ? 1 : 0) - (b.own ? 1 : 0));

  const stateOf = (line: Line) =>
    !line.own ? (
      <Badge tone="success">{t('holiday-active')}</Badge>
    ) : line.own.switchedOff ? (
      <Badge tone="neutral">{t('holiday-off')}</Badge>
    ) : (
      <Badge tone="info">{t('holiday-hotel')}</Badge>
    );
  const sourceOf = (line: Line) => (line.own ? hotel.name : t('holiday-source-central', { region: region ?? '' }));

  function open(day: HotelHoliday | null) {
    setForm(day ? { date: day.date, name: day.name, halfDay: day.halfDay } : { date: '', name: '', halfDay: false });
    setErrors({});
    setEditing({ id: day?.id ?? newId(), day });
  }

  function explain(error: unknown) {
    if (error instanceof ApiError && error.code === 'VERSION_CONFLICT') return setErrors({ form: t('changed-meanwhile') });
    const code = error instanceof ApiError ? error.details[0]?.code : undefined;
    if (code === 'date.statutory') return setErrors({ date: t('holiday-date-statutory') });
    if (code === 'date.taken') return setErrors({ date: t('holiday-date-taken') });
    if (code === 'date.invalid') return setErrors({ date: t('holiday-date-invalid') });
    if (code === 'name.length') return setErrors({ name: t('holiday-name-length') });
    setErrors({ form: t('holiday-failed') });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!editing || busy) return;
    const name = form.name.trim();
    if (name.length === 0 || name.length > 100) return setErrors({ name: t('holiday-name-length') });
    setBusy(true);
    setErrors({});
    try {
      await api(`/admin/time/holidays/${editing.id}`, {
        method: 'PUT',
        body: { unitId: hotel.id, date: form.date, name, halfDay: form.halfDay, ...(editing.day ? { version: editing.day.version } : {}) },
      });
      setEditing(null);
      router.refresh();
    } catch (error) {
      explain(error);
    } finally {
      setBusy(false);
    }
  }

  async function switchDay(day: HotelHoliday) {
    if (busy) return;
    setBusy(true);
    setErrors({});
    try {
      await api(`/admin/time/holidays/${day.id}/switch`, { body: { on: day.switchedOff, version: day.version } });
      setEditing(null);
      router.refresh();
    } catch (error) {
      explain(error);
    } finally {
      setBusy(false);
    }
  }

  const yearLink = (year: number) => `/admin/time/settings?year=${year}`;
  const editButton = (line: Line) =>
    mayEdit && line.own ? (
      <Button variant="ghost" size="small" onClick={() => line.own && open(line.own)}>
        {tCommon('change')}
      </Button>
    ) : null;

  return (
    <Panel
      title={t('holidays-of-year', { year: holidays.year })}
      actions={
        <div className="flex items-center gap-1">
          {holidays.year > years.first ? (
            <Link
              href={yearLink(holidays.year - 1)}
              className={buttonVariants({ variant: 'ghost', size: 'small' })}
              aria-label={t('year-before')}
            >
              <ChevronLeft className="size-4" />
            </Link>
          ) : null}
          {holidays.year < years.last ? (
            <Link
              href={yearLink(holidays.year + 1)}
              className={buttonVariants({ variant: 'ghost', size: 'small' })}
              aria-label={t('year-after')}
            >
              <ChevronRight className="size-4" />
            </Link>
          ) : null}
        </div>
      }
    >
      <p className="text-xs text-fg-muted">{region ? t('holidays-intro', { region }) : t('holidays-intro-no-region')}</p>
      {holidays.region && !holidays.rulesKnown ? (
        <Alert tone="warning" title={t('holidays-rules-unknown', { region: region ?? holidays.region })} />
      ) : null}
      {!holidays.region ? <Alert tone="warning" title={t('holidays-no-region')} /> : null}
      {lines.length > 0 ? (
        <>
          {/* U-3 exception: one year's holidays, a short table that never outgrows the screen. */}
          <div className="hidden overflow-x-auto rounded-md border border-border md:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-muted text-fg-muted">
                  <th className="px-3 py-2 text-start font-medium">{t('holiday-date')}</th>
                  <th className="px-3 py-2 text-start font-medium">{t('holiday')}</th>
                  <th className="px-3 py-2 text-start font-medium">{t('holiday-state')}</th>
                  <th className="px-3 py-2 text-start font-medium">{t('holiday-source')}</th>
                  <th className="w-24" />
                </tr>
              </thead>
              <tbody>
                {lines.map((line) => (
                  <tr key={`${line.date}-${line.own?.id ?? 'statutory'}`} data-holiday={line.date} className="border-t border-border">
                    <td className="px-3 py-3">{dayText(line.date)}</td>
                    <td className="px-3 py-3">{line.name}</td>
                    <td className="px-3 py-3">{stateOf(line)}</td>
                    <td className="px-3 py-3 text-fg-muted">{sourceOf(line)}</td>
                    <td className="px-3 py-2 text-end">{editButton(line)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="flex flex-col gap-3 md:hidden">
            {lines.map((line) => (
              <ListRow
                key={`${line.date}-${line.own?.id ?? 'statutory'}`}
                icon={<CalendarDays />}
                title={dayText(line.date)}
                meta={`${line.name} · ${sourceOf(line)}`}
                badge={stateOf(line)}
                muted={line.own?.switchedOff ?? false}
                action={editButton(line)}
              />
            ))}
          </ul>
        </>
      ) : (
        <p className="text-sm text-fg-muted">{t('holidays-none')}</p>
      )}
      {mayEdit ? (
        <div>
          <Button variant="outline" onClick={() => open(null)}>
            {t('add-holiday-hotelspecific')}
          </Button>
        </div>
      ) : null}

      <Sheet
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing?.day ? t('change-holiday') : t('add-holiday-hotelspecific')}
        subtitle={hotel.name}
        closeLabel={tCommon('close')}
        onSubmit={(event) => void save(event)}
        footer={<SheetFooter onClose={() => setEditing(null)} busy={busy} label={tCommon('save')} />}
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        <p className="text-sm text-fg-muted">{t('holiday-own-hint')}</p>
        <Field label={t('holiday-date')} htmlFor="holiday-date" error={errors.date}>
          <DateField id="holiday-date" value={form.date} invalid={Boolean(errors.date)} onChange={(date) => setForm({ ...form, date })} />
        </Field>
        <Field label={t('holiday-name')} htmlFor="holiday-name" error={errors.name}>
          <Input
            id="holiday-name"
            value={form.name}
            maxLength={100}
            invalid={Boolean(errors.name)}
            onChange={(event) => setForm({ ...form, name: event.target.value })}
          />
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className={checkClass}
            checked={form.halfDay}
            onChange={(event) => setForm({ ...form, halfDay: event.target.checked })}
          />
          {t('holiday-half-day')}
        </label>
        {editing?.day ? (
          <div>
            <Button variant="outline" disabled={busy} onClick={() => editing.day && void switchDay(editing.day)}>
              {editing.day.switchedOff ? t('holiday-switch-on') : t('holiday-switch-off')}
            </Button>
          </div>
        ) : null}
      </Sheet>
    </Panel>
  );
}
