'use client';
// UI rule U-11 (rule DT-1, MGMT-23): the portal's own date and time fields. A date is typed or picked
// as DD.MM.YYYY and a time as HH:MM in 24-hour form, in every language and browser; the browser's own
// fields follow the browser's language (an English one shows 03/05/2027 and "2:30 PM").
//
// `value` is the stored form (YYYY-MM-DD, HH:mm) once the text is a real date or time, '' when empty,
// and the text as typed until then. The form sends what it holds: the server refuses a text that is
// no date, so a mistyped date can neither be saved nor silently dropped. The field says so itself as
// soon as it is left.
import { CalendarDays, ChevronLeft, ChevronRight, Clock } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { addDays, dayText, isClock, isDay, monthGrid, monthOf, parseClock, parseDay } from '@/lib/day-input';
import { todayInBerlin } from '@/lib/format';
import { useDismiss } from '@/lib/use-dismiss';

const iconButton =
  'absolute inset-y-0 end-0 flex w-11 items-center justify-center rounded-sm text-fg-muted hover:text-fg disabled:opacity-50';
const popover = 'absolute start-0 top-full z-30 mt-1 rounded-md border border-border bg-raised shadow-lg';
const note = 'mt-1.5 text-sm text-status-danger-fg';

export function DateField({
  id,
  value,
  onChange,
  min,
  max,
  invalid,
  disabled,
  className,
}: {
  id: string;
  /** YYYY-MM-DD, '' or the text as typed. */
  value: string;
  onChange: (value: string) => void;
  /** The first and last day that can be chosen (YYYY-MM-DD). The server checks them too. */
  min?: string;
  max?: string;
  invalid?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  const t = useTranslations('common');
  const box = useRef<HTMLDivElement>(null);
  // The text while the field has the cursor; afterwards the field shows the value.
  const [typing, setTyping] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  useDismiss(box, open, () => setOpen(false));

  const real = isDay(value);
  const wrong = typing === null && value !== '' && !real;
  const tooEarly = typing === null && real && min !== undefined && value < min;
  const tooLate = typing === null && real && max !== undefined && value > max;
  const problem = wrong
    ? t('not-a-date')
    : tooEarly
      ? t('date-earliest', { date: dayText(min) })
      : tooLate
        ? t('date-latest', { date: dayText(max) })
        : null;

  return (
    <div ref={box} className={cn('relative', className)}>
      <div className="relative">
        <Input
          id={id}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          placeholder={t('date-placeholder')}
          value={typing ?? dayText(value)}
          disabled={disabled}
          invalid={invalid || problem !== null}
          aria-describedby={problem ? `${id}-format` : undefined}
          className="pe-11"
          onChange={(event) => {
            const text = event.target.value;
            setTyping(text);
            onChange(parseDay(text, false) ?? text.trim());
          }}
          onBlur={(event) => {
            const day = parseDay(event.target.value, true);
            setTyping(null);
            if (day && day !== value) onChange(day);
          }}
        />
        <button
          type="button"
          className={iconButton}
          aria-label={t('open-calendar')}
          aria-expanded={open}
          disabled={disabled}
          onClick={() => setOpen((was) => !was)}
        >
          <CalendarDays aria-hidden className="size-4.5" />
        </button>
      </div>
      {problem ? (
        <p id={`${id}-format`} role="alert" className={note}>
          {problem}
        </p>
      ) : null}
      {open ? (
        <Calendar
          chosen={real ? value : null}
          min={min}
          max={max}
          onChoose={(day) => {
            setTyping(null);
            onChange(day);
            setOpen(false);
            box.current?.querySelector('input')?.focus();
          }}
        />
      ) : null}
    </div>
  );
}

/** One month, Monday first. Arrow keys move through the days, Page Up and Page Down through the months. */
function Calendar({ chosen, min, max, onChoose }: { chosen: string | null; min?: string; max?: string; onChoose: (day: string) => void }) {
  const t = useTranslations('common');
  const locale = useLocale();
  const today = todayInBerlin();
  const within = (day: string) => (min === undefined || day >= min) && (max === undefined || day <= max);
  const start = chosen ?? (within(today) ? today : (min ?? today));
  // The day the keyboard is on; the month in view follows it.
  const [at, setAt] = useState(start);
  const grid = useRef<HTMLDivElement>(null);
  const moved = useRef(true);
  useEffect(() => {
    // Open, or moved by key: the day gets the focus. Not after a click on the month arrows.
    if (!moved.current) return;
    moved.current = false;
    grid.current?.querySelector<HTMLButtonElement>(`[data-day="${at}"]`)?.focus();
    grid.current?.scrollIntoView({ block: 'nearest' });
  }, [at]);

  const month = monthOf(at);
  const days = monthGrid(month);
  // Month names and weekdays in the person's language; the date itself is always DD.MM.YYYY.
  const title = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}T00:00:00Z`));
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  const weekdayLong = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' });

  const go = (day: string, byKey: boolean) => {
    moved.current = byKey;
    setAt(day);
  };
  const shiftMonth = (shift: number, byKey: boolean) => {
    const target = monthOf(at, shift);
    // The same day of the month where it exists, else the month's last.
    const day = addDays(target, Number(at.slice(8)) - 1);
    go(monthOf(day) === target ? day : addDays(monthOf(target, 1), -1), byKey);
  };
  const onKey = (event: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
    if (step !== undefined) go(addDays(at, step), true);
    else if (event.key === 'PageUp') shiftMonth(-1, true);
    else if (event.key === 'PageDown') shiftMonth(1, true);
    else return;
    event.preventDefault();
  };

  return (
    <div className={cn(popover, 'w-[19rem] max-w-[calc(100vw-3rem)] p-3')} role="dialog" aria-label={t('open-calendar')}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <button
          type="button"
          aria-label={t('previous-month')}
          className="rounded-sm p-2 text-fg-muted hover:bg-muted"
          onClick={() => shiftMonth(-1, false)}
        >
          <ChevronLeft aria-hidden className="size-4 rtl:rotate-180" />
        </button>
        <p aria-live="polite" className="text-sm font-medium">
          {title}
        </p>
        <button
          type="button"
          aria-label={t('next-month')}
          className="rounded-sm p-2 text-fg-muted hover:bg-muted"
          onClick={() => shiftMonth(1, false)}
        >
          <ChevronRight aria-hidden className="size-4 rtl:rotate-180" />
        </button>
      </div>
      {/* The grid is a plain grid of buttons: one of them is in the tab order, the arrow keys reach the others. */}
      <div ref={grid} className="grid grid-cols-7 gap-0.5 text-center text-sm" onKeyDown={onKey}>
        {days.slice(0, 7).map((day) => (
          <span key={day} className="py-1 text-xs text-fg-muted" title={weekdayLong.format(new Date(`${day}T00:00:00Z`))}>
            {weekday.format(new Date(`${day}T00:00:00Z`))}
          </span>
        ))}
        {days.map((day) => (
          <button
            key={day}
            type="button"
            data-day={day}
            tabIndex={day === at ? 0 : -1}
            disabled={!within(day)}
            aria-label={dayText(day)}
            aria-pressed={day === chosen}
            aria-current={day === today ? 'date' : undefined}
            onClick={() => onChoose(day)}
            className={cn(
              'flex h-9 items-center justify-center rounded-sm hover:bg-muted disabled:opacity-40 disabled:hover:bg-transparent',
              monthOf(day) !== month && 'text-fg-subtle',
              day === today && 'font-semibold text-fg-brand ring-1 ring-inset ring-border-control',
              day === chosen && 'bg-secondary font-medium text-fg-on-brand hover:bg-secondary',
            )}
          >
            {Number(day.slice(8))}
          </button>
        ))}
      </div>
      {within(today) ? (
        <div className="mt-2 flex justify-end">
          <Button type="button" variant="outline" size="small" onClick={() => onChoose(today)}>
            {t('today')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

const HALF_HOURS = Array.from({ length: 48 }, (_, index) => `${String(Math.floor(index / 2)).padStart(2, '0')}:${index % 2 ? '30' : '00'}`);

export function TimeField({
  id,
  value,
  onChange,
  invalid,
  disabled,
  className,
}: {
  id: string;
  /** HH:mm, '' or the text as typed. */
  value: string;
  onChange: (value: string) => void;
  invalid?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  const t = useTranslations('common');
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [typing, setTyping] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  useDismiss(box, open, () => setOpen(false));
  const wrong = typing === null && value !== '' && !isClock(value);
  // The list opens at the chosen time, or in the morning: nobody scrolls from midnight.
  useEffect(() => {
    if (!open) return;
    const near = isClock(value) ? `${value.slice(0, 3)}${value.slice(3) < '30' ? '00' : '30'}` : '08:00';
    list.current?.querySelector<HTMLElement>(`[data-time="${near}"]`)?.scrollIntoView({ block: 'start' });
    // Only when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  return (
    <div ref={box} className={cn('relative', className)}>
      <div className="relative">
        <Input
          id={id}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          placeholder={t('time-placeholder')}
          value={typing ?? value}
          disabled={disabled}
          invalid={invalid || wrong}
          aria-describedby={wrong ? `${id}-format` : undefined}
          className="pe-11"
          onChange={(event) => {
            const text = event.target.value;
            setTyping(text);
            onChange(parseClock(text, false) ?? text.trim());
          }}
          onBlur={(event) => {
            const time = parseClock(event.target.value, true);
            setTyping(null);
            if (time && time !== value) onChange(time);
          }}
        />
        <button
          type="button"
          className={iconButton}
          aria-label={t('choose-time')}
          aria-expanded={open}
          disabled={disabled}
          onClick={() => setOpen((was) => !was)}
        >
          <Clock aria-hidden className="size-4.5" />
        </button>
      </div>
      {wrong ? (
        <p id={`${id}-format`} role="alert" className={note}>
          {t('not-a-time')}
        </p>
      ) : null}
      {open ? (
        <ul ref={list} aria-label={t('choose-time')} className={cn(popover, 'max-h-56 w-28 overflow-y-auto p-1 text-sm')}>
          {HALF_HOURS.map((time) => (
            <li key={time}>
              <button
                type="button"
                data-time={time}
                aria-pressed={time === value}
                className={cn(
                  'w-full rounded-sm px-3 py-1.5 text-start hover:bg-muted',
                  time === value && 'bg-secondary font-medium text-fg-on-brand hover:bg-secondary',
                )}
                onClick={() => {
                  setTyping(null);
                  onChange(time);
                  setOpen(false);
                  box.current?.querySelector('input')?.focus();
                }}
              >
                {time}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** A day and a clock time side by side (hotel time). The label of the field belongs to the day. */
export function DateTimeField({
  id,
  day,
  time,
  onChange,
  min,
  invalid,
}: {
  id: string;
  day: string;
  time: string;
  onChange: (day: string, time: string) => void;
  min?: string;
  invalid?: boolean;
}) {
  const t = useTranslations('common');
  return (
    <div className="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-2">
      <DateField id={id} value={day} min={min} invalid={invalid} onChange={(next) => onChange(next, time)} />
      <div>
        <label htmlFor={`${id}-time`} className="sr-only">
          {t('time')}
        </label>
        <TimeField id={`${id}-time`} value={time} invalid={invalid} onChange={(next) => onChange(day, next)} />
      </div>
    </div>
  );
}
