'use client';
// EMP-06 Korrektur beantragen (frames 87:4913 desktop, 87:5355 phone; T-18). Phone first. The day, the entry (start,
// end, a pause's start or end, a pause added or removed, the whole entry removed; a day without time: the missing day),
// the original beside the requested time, and the reason. Sent under an id made once for the form, so a lost answer
// sent again is one request (X-19); then the request's page, where a photo or receipt is added (frame 87:5802: the file
// place needs the request first).
import type { DayRow } from '@elisapart/core';
import { ArrowRight } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo, useRef, useState } from 'react';
import { selectClass, textareaClass } from '@/components/admin/form';
import { PageHeader } from '@/components/admin/page-header';
import { TARGET_KEY } from '@/components/time/correction-keys';
import { clock, dayOfMoment, momentOn } from '@/components/time/correction-values';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DateField, TimeField } from '@/components/ui/date-field';
import { api, ApiError } from '@/lib/api';
import { isDay } from '@/lib/day-input';
import { newId } from '@/lib/ids';
import { correctionErrorKey } from '@/components/time/correction-errors';

type Target = 'WORK_START' | 'WORK_END' | 'PAUSE_START' | 'PAUSE_END' | 'ADD_PAUSE' | 'REMOVE_PAUSE' | 'REMOVE_RECORD' | 'MISSING_RECORD';

interface Choice {
  key: string;
  target: Target;
  label: string;
  unitId: string;
  recordKey: string | null;
  pauseKey: string | null;
  /** What the entry shows now ("—" for nothing yet). */
  original: string;
  /** The record's start: a later time before it is the next day's (a night shift). */
  notBefore: string | null;
  /** Review 11 F-05 (D-4): the day a typed time is built on: the record's start, else the shift's, else the date. */
  baseDay: string;
}

const REASON_MAX = 500;

export function CorrectionForm({
  date,
  today,
  days,
  hotels,
  record,
}: {
  date: string;
  today: string;
  days: DayRow[];
  hotels: { unitId: string; name: string }[];
  record: string | null;
}) {
  const t = useTranslations('mytime');
  const locale = useLocale();
  const router = useRouter();
  const id = useRef(newId());
  const named = hotels.length > 1;
  const hotelName = new Map(hotels.map((h) => [h.unitId, h.name]));

  const choices = useMemo(() => {
    const list: Choice[] = [];
    for (const day of days) {
      if (!day.recordKey || !day.startAt) continue;
      const where = named ? ` · ${hotelName.get(day.unitId) ?? ''}` : '';
      const base = {
        unitId: day.unitId,
        recordKey: day.recordKey,
        notBefore: String(day.startAt),
        baseDay: dayOfMoment(day.startAt, date),
      };
      const add = (key: string, target: Target, label: string, original: string, pauseKey: string | null = null) =>
        list.push({ ...base, key: `${day.recordKey}:${key}`, target, label: `${label}${where}`, original, pauseKey });
      add('start', 'WORK_START', `${t(TARGET_KEY.WORK_START)} ${clock(day.startAt)}`, clock(day.startAt));
      if (day.endAt) add('end', 'WORK_END', `${t(TARGET_KEY.WORK_END)} ${clock(day.endAt)}`, clock(day.endAt));
      for (const p of day.pauses) {
        const span = `${clock(p.startAt)}–${p.endAt ? clock(p.endAt) : '…'}`;
        add(`ps:${p.pauseKey}`, 'PAUSE_START', `${t(TARGET_KEY.PAUSE_START)} ${clock(p.startAt)}`, clock(p.startAt), p.pauseKey);
        add(
          `pe:${p.pauseKey}`,
          'PAUSE_END',
          p.endAt ? `${t(TARGET_KEY.PAUSE_END)} ${clock(p.endAt)}` : t('missing', { entry: t(TARGET_KEY.PAUSE_END) }),
          p.endAt ? clock(p.endAt) : '—',
          p.pauseKey,
        );
        add(`pr:${p.pauseKey}`, 'REMOVE_PAUSE', `${t(TARGET_KEY.REMOVE_PAUSE)} ${span}`, span, p.pauseKey);
      }
      if (day.endAt) add('add-pause', 'ADD_PAUSE', t(TARGET_KEY.ADD_PAUSE), '—');
      add('remove', 'REMOVE_RECORD', t(TARGET_KEY.REMOVE_RECORD), `${clock(day.startAt)}–${day.endAt ? clock(day.endAt) : '…'}`);
    }
    for (const h of hotels)
      list.push({
        key: `missing:${h.unitId}`,
        target: 'MISSING_RECORD',
        label: named ? `${t(TARGET_KEY.MISSING_RECORD)} · ${h.name}` : t(TARGET_KEY.MISSING_RECORD),
        unitId: h.unitId,
        recordKey: null,
        pauseKey: null,
        original: '—',
        notBefore: null,
        baseDay: dayOfMoment(days.find((d) => d.unitId === h.unitId && !d.recordKey && d.shift)?.shift?.startAt, date),
      });
    return list;
    // The rows and hotels are the page's; they change only with a new page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days, hotels]);

  const first = choices.find((c) => c.recordKey === record) ?? choices.find((c) => c.target !== 'MISSING_RECORD') ?? choices[0];
  const [choiceKey, setChoiceKey] = useState(first?.key ?? '');
  const [dateText, setDateText] = useState(date);
  const choice = choices.find((c) => c.key === choiceKey) ?? first;
  const [at, setAt] = useState('');
  const [startAt, setStartAt] = useState('');
  const [endAt, setEndAt] = useState('');
  const [pauseFrom, setPauseFrom] = useState('');
  const [pauseTo, setPauseTo] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dayLabel = new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`));
  const kind = !choice
    ? 'none'
    : choice.target === 'MISSING_RECORD'
      ? 'day'
      : choice.target === 'ADD_PAUSE'
        ? 'pause'
        : choice.target === 'REMOVE_PAUSE' || choice.target === 'REMOVE_RECORD'
          ? 'none'
          : 'time';

  /** The request's value from the typed times; a message when one is missing or does not exist. */
  function requested(): { value: unknown } | { problem: string } {
    if (!choice) return { problem: t('error-generic') };
    const after = choice.target === 'WORK_START' ? null : choice.notBefore;
    if (kind === 'time') {
      const moment = momentOn(choice.baseDay, at, after);
      return moment ? { value: { at: moment.toISOString() } } : { problem: t('error-time-missing') };
    }
    if (kind === 'pause') {
      const from = momentOn(choice.baseDay, pauseFrom, after);
      const to = from ? momentOn(choice.baseDay, pauseTo, from) : null;
      return from && to ? { value: { startAt: from.toISOString(), endAt: to.toISOString() } } : { problem: t('error-time-missing') };
    }
    if (kind === 'day') {
      const start = momentOn(choice.baseDay, startAt);
      const end = start ? momentOn(choice.baseDay, endAt, start) : null;
      if (!start || !end) return { problem: t('error-time-missing') };
      const pauses = [];
      if (pauseFrom || pauseTo) {
        const from = momentOn(choice.baseDay, pauseFrom, start);
        const to = from ? momentOn(choice.baseDay, pauseTo, from) : null;
        if (!from || !to) return { problem: t('error-time-missing') };
        pauses.push({ startAt: from.toISOString(), endAt: to.toISOString() });
      }
      return { value: { startAt: start.toISOString(), endAt: end.toISOString(), pauses } };
    }
    return { value: {} };
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!choice || busy) return;
    const ask = requested();
    if ('problem' in ask) return setError(ask.problem);
    if (!reason.trim()) return setError(t('error-reason'));
    setBusy(true);
    setError(null);
    try {
      await api(`/time/corrections/${id.current}`, {
        method: 'PUT',
        body: {
          unitId: choice.unitId,
          workDate: date,
          recordKey: choice.recordKey,
          target: choice.target,
          pauseKey: choice.pauseKey,
          requestedValue: ask.value,
          reason: reason.trim(),
        },
      });
      router.push(`/time/corrections/${id.current}?sent=1`);
    } catch (failure) {
      // A refusal is final for this form: a new try is a new request (a new id).
      if (failure instanceof ApiError) id.current = newId();
      setError(t(correctionErrorKey(failure)));
      setBusy(false);
    }
  }

  const time = (label: string, value: string, set: (v: string) => void, name: string) => (
    <div className="flex flex-col gap-1 text-sm">
      <label htmlFor={`correction-${name}`}>{label}</label>
      <TimeField id={`correction-${name}`} value={value} onChange={set} className="w-32" />
    </div>
  );

  return (
    <form onSubmit={submit} className="flex max-w-2xl flex-col gap-4" noValidate>
      <PageHeader title={t('request-correction')} subtitle={choice ? `${dayLabel} · ${t(TARGET_KEY[choice.target])}` : dayLabel} />
      {error ? <Alert tone="danger" title={error} /> : null}
      <h2 className="text-base font-semibold">{t('entry-section')}</h2>
      <div className="flex flex-col gap-1 text-sm">
        <label htmlFor="correction-date">
          {t('day')}{' '}
          <span aria-hidden className="text-status-danger-fg">
            *
          </span>
        </label>
        <DateField
          id="correction-date"
          value={dateText}
          max={today}
          onChange={(value) => {
            setDateText(value);
            if (isDay(value) && value <= today && value !== date) router.replace(`/time/corrections/new?date=${value}`);
          }}
          className="w-44"
        />
      </div>
      <label className="flex flex-col gap-1 text-sm">
        <span>
          {t('entry')}{' '}
          <span aria-hidden className="text-status-danger-fg">
            *
          </span>
        </span>
        <select
          name="entry"
          className={selectClass}
          value={choice?.key ?? ''}
          onChange={(e) => {
            setChoiceKey(e.target.value);
            setError(null);
          }}
        >
          {choices.map((c) => (
            <option key={c.key} value={c.key}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      {days.every((d) => !d.recordKey) ? <p className="text-sm text-fg-muted">{t('none-on-day')}</p> : null}

      {choice ? (
        <section
          aria-label={t('original-vs-requested')}
          className="flex flex-wrap items-center gap-4 rounded-md border border-border bg-surface p-4"
        >
          <div className="flex min-w-24 flex-col gap-1">
            <span className="text-xs text-fg-muted">{t('original')}</span>
            <span className="text-lg font-medium text-fg-muted">{choice.original}</span>
          </div>
          <ArrowRight className="size-4 text-fg-muted" aria-hidden />
          <div className="flex flex-wrap gap-3">
            {kind === 'time' ? time(t('requested'), at, setAt, 'at') : null}
            {kind === 'pause' ? (
              <>
                {time(t('pause-from'), pauseFrom, setPauseFrom, 'pauseFrom')}
                {time(t('pause-to'), pauseTo, setPauseTo, 'pauseTo')}
              </>
            ) : null}
            {kind === 'day' ? (
              <>
                {time(t('start'), startAt, setStartAt, 'startAt')}
                {time(t('end'), endAt, setEndAt, 'endAt')}
                {time(t('pause-from-optional'), pauseFrom, setPauseFrom, 'pauseFrom')}
                {time(t('pause-to'), pauseTo, setPauseTo, 'pauseTo')}
              </>
            ) : null}
            {kind === 'none' ? <span className="text-lg font-medium">{t('removed')}</span> : null}
          </div>
        </section>
      ) : null}

      <label className="flex flex-col gap-1 text-sm">
        <span>
          {t('reason')}{' '}
          <span aria-hidden className="text-status-danger-fg">
            *
          </span>
        </span>
        <textarea
          name="reason"
          rows={3}
          maxLength={REASON_MAX}
          required
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className={textareaClass}
        />
        <span className="self-end text-xs text-fg-muted">
          {reason.length} / {REASON_MAX}
        </span>
      </label>
      <p className="text-sm text-fg-muted">{t('files-after')}</p>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" onClick={() => router.push(`/time/records?month=${date.slice(0, 7)}`)}>
          {t('cancel')}
        </Button>
        <Button type="submit" disabled={busy || !choice}>
          {busy ? t('wait') : t('submit')}
        </Button>
      </div>
    </form>
  );
}
