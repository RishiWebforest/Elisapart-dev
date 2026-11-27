'use client';
// The rule of a recurring task (RC-1, decision D-5), for "New task" and the series sheet: every N days;
// every N weeks on chosen weekdays; every N months on a day (or the last day); every year on a date;
// an optional last day. `ruleText` reads a rule back ("Every 2 weeks on Mon, Thu").
import { useTranslations } from 'next-intl';
import { selectClass } from '@/components/admin/form';
import { Switch } from '@/components/admin/switch';
import { DateField } from '@/components/ui/date-field';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { cn } from '@/lib/cn';

export type RepeatUnit = 'DAY' | 'WEEK' | 'MONTH' | 'YEAR';

export interface Repeat {
  on: boolean;
  every: number;
  unit: RepeatUnit;
  weekdays: number[];
  /** 1–31, or -1 for the last day of the month. */
  monthDay: number;
  month: number;
  endsOn: string;
}

export interface Rule {
  every: number;
  unit: RepeatUnit;
  weekdays: number[];
  monthDay: number | null;
  month: number | null;
}

/** ISO weekday of a day (1 = Monday … 7 = Sunday). */
const weekdayOf = (day: string) => ((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;

/** A weekly rule on the weekday of the first due date, as a start. */
export function defaultRepeat(day: string): Repeat {
  const [, month, monthDay] = day.split('-').map(Number) as [number, number, number];
  return { on: false, every: 1, unit: 'WEEK', weekdays: [weekdayOf(day)], monthDay, month, endsOn: '' };
}

export function ruleOf(repeat: Repeat): Rule {
  return {
    every: repeat.unit === 'YEAR' ? 1 : Math.max(1, Math.floor(repeat.every)),
    unit: repeat.unit,
    weekdays: repeat.unit === 'WEEK' ? [...repeat.weekdays].sort((a, b) => a - b) : [],
    monthDay: repeat.unit === 'MONTH' || repeat.unit === 'YEAR' ? repeat.monthDay : null,
    month: repeat.unit === 'YEAR' ? repeat.month : null,
  };
}

/** Short weekday names, Monday first, in the reader's language. */
export function weekdayNames(locale: string): string[] {
  const format = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  // 1 January 2024 was a Monday.
  return Array.from({ length: 7 }, (_, index) => format.format(new Date(Date.UTC(2024, 0, 1 + index))));
}

export function monthNames(locale: string): string[] {
  const format = new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' });
  return Array.from({ length: 12 }, (_, index) => format.format(new Date(Date.UTC(2024, index, 1))));
}

/** "Every 2 weeks on Mon, Thu", "Monthly on the last day", "Every year on 31 March". */
export function useRuleText() {
  const t = useTranslations('tasks');
  return (rule: Rule, locale: string): string => {
    if (rule.unit === 'DAY') return t('rule-day', { n: rule.every });
    if (rule.unit === 'WEEK') {
      const names = weekdayNames(locale);
      return t('rule-week', { n: rule.every, days: rule.weekdays.map((day) => names[day - 1]).join(', ') });
    }
    const last = rule.monthDay === -1 ? 'yes' : 'no';
    const day = String(rule.monthDay);
    if (rule.unit === 'MONTH') return t('rule-month', { n: rule.every, day, last });
    return t('rule-year', { day, last, month: monthNames(locale)[(rule.month ?? 1) - 1] ?? '' });
  };
}

export function RepeatFields({
  value,
  onChange,
  errors,
  locale,
  fixed = false,
}: {
  value: Repeat;
  onChange: (next: Repeat) => void;
  errors: Record<string, string>;
  locale: string;
  /** In the series sheet the switch is not shown: the series repeats. */
  fixed?: boolean;
}) {
  const t = useTranslations('tasks');
  const set = (patch: Partial<Repeat>) => onChange({ ...value, ...patch });
  const names = weekdayNames(locale);
  const months = monthNames(locale);
  const dayOptions = (
    <>
      {Array.from({ length: 31 }, (_, index) => (
        <option key={index + 1} value={index + 1}>
          {index + 1}
        </option>
      ))}
      <option value={-1}>{t('rule-last-day')}</option>
    </>
  );
  return (
    <div className="flex flex-col gap-4">
      {fixed ? null : (
        <label className="flex items-center gap-3 text-sm">
          <Switch checked={value.on} label={t('repeat')} onChange={(on) => set({ on })} />
          <span>
            {t('repeat')}
            <span className="block text-xs text-fg-muted">{t('repeat-hint')}</span>
          </span>
        </label>
      )}
      {value.on || fixed ? (
        <div className="flex flex-col gap-4 rounded-lg border border-border p-4">
          <div className="grid grid-cols-2 gap-4">
            {value.unit === 'YEAR' ? null : (
              <Field label={t('repeat-every')} htmlFor="repeat-every" error={errors.every}>
                <Input
                  id="repeat-every"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={366}
                  value={String(value.every)}
                  invalid={Boolean(errors.every)}
                  onChange={(e) => set({ every: Number(e.target.value) || 1 })}
                />
              </Field>
            )}
            <Field label={t('repeat-unit')} htmlFor="repeat-unit" error={errors.unit}>
              <select
                id="repeat-unit"
                className={selectClass}
                value={value.unit}
                onChange={(e) => set({ unit: e.target.value as RepeatUnit })}
              >
                <option value="DAY">{t('repeat-days')}</option>
                <option value="WEEK">{t('repeat-weeks')}</option>
                <option value="MONTH">{t('repeat-months')}</option>
                <option value="YEAR">{t('repeat-years')}</option>
              </select>
            </Field>
          </div>
          {value.unit === 'WEEK' ? (
            <Field label={t('repeat-on-days')} htmlFor="repeat-day-1" error={errors.weekdays}>
              <div role="group" aria-label={t('repeat-on-days')} className="flex flex-wrap gap-1.5">
                {names.map((name, index) => {
                  const day = index + 1;
                  const chosen = value.weekdays.includes(day);
                  return (
                    <button
                      key={day}
                      id={`repeat-day-${day}`}
                      type="button"
                      aria-pressed={chosen}
                      onClick={() => set({ weekdays: chosen ? value.weekdays.filter((d) => d !== day) : [...value.weekdays, day] })}
                      className={cn(
                        'h-11 min-w-11 rounded-sm border px-2 text-sm',
                        chosen ? 'border-secondary bg-secondary text-fg-on-brand' : 'border-border-control bg-surface text-fg',
                      )}
                    >
                      {name}
                    </button>
                  );
                })}
              </div>
            </Field>
          ) : null}
          {value.unit === 'MONTH' || value.unit === 'YEAR' ? (
            <div className="grid grid-cols-2 gap-4">
              {value.unit === 'YEAR' ? (
                <Field label={t('repeat-month')} htmlFor="repeat-month" error={errors.month}>
                  <select
                    id="repeat-month"
                    className={selectClass}
                    value={value.month}
                    onChange={(e) => set({ month: Number(e.target.value) })}
                  >
                    {months.map((name, index) => (
                      <option key={name} value={index + 1}>
                        {name}
                      </option>
                    ))}
                  </select>
                </Field>
              ) : null}
              <Field label={t('repeat-day')} htmlFor="repeat-month-day" error={errors.monthDay} hint={t('repeat-day-hint')}>
                <select
                  id="repeat-month-day"
                  className={selectClass}
                  value={value.monthDay}
                  onChange={(e) => set({ monthDay: Number(e.target.value) })}
                >
                  {dayOptions}
                </select>
              </Field>
            </div>
          ) : null}
          <Field label={t('repeat-ends')} htmlFor="repeat-ends" error={errors.endsOn} hint={t('repeat-ends-hint')}>
            <DateField id="repeat-ends" value={value.endsOn} onChange={(endsOn) => set({ endsOn })} />
          </Field>
        </div>
      ) : null}
    </div>
  );
}
