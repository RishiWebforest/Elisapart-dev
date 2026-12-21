'use client';
// ADM-08's day sheet (plan row 8; T-24): the planned shift, every version of the record newest first (why, when, by
// whom, the correction's number, the times and their sources, the pauses), the record's corrections, and "Zeit ändern"
// for who may change it (not one's own record). A shift without a record offers "Zeit erfassen": a missing day under a
// new record key, made by the page and kept until it is answered (X-19). Each change has a cause (nothing chosen in
// advance, D-4) and a reason.
import type { DayRow, RecordDayView } from '@elisapart/core';
import { Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/admin/badge';
import { checkClass, selectClass, textareaClass } from '@/components/admin/form';
import { FieldRow } from '@/components/admin/panel';
import { HistoryButton } from '@/components/history/history-panel';
import { correctionErrorKey } from '@/components/time/correction-errors';
import { CAUSE_KEY, STATE_KEY, TARGET_KEY } from '@/components/time/correction-keys';
import { clock, dayOfMoment, momentOn } from '@/components/time/correction-values';
import { Alert } from '@/components/ui/alert';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { Button } from '@/components/ui/button';
import { TimeField } from '@/components/ui/date-field';
import { api } from '@/lib/api';
import { formatDateTime, formatTime } from '@/lib/format';
import { newId } from '@/lib/ids';

const CAUSES = ['EMPLOYEE', 'TECHNICAL', 'ADMIN'] as const;
type Cause = (typeof CAUSES)[number];
const REASON_KEY = {
  CLOCK_EVENT: 'reason-clock-event',
  CORRECTION_APPROVED: 'reason-correction-approved',
  ADMIN_EDIT: 'reason-admin-edit',
  OFFLINE_SYNC: 'reason-offline-sync',
  STALE_SESSION_AUTO_CLOSE: 'reason-stale-session',
  VOIDED: 'reason-voided',
} as const;
const reasonKey = (reason: string) => REASON_KEY[reason as keyof typeof REASON_KEY] ?? 'reason-clock-event';

interface PauseLine {
  pauseKey?: string;
  from: string;
  to: string;
}

const hhmm = (value: Date | string | null | undefined) => (value ? formatTime(new Date(value)) : '');

export function DaySheet({
  day,
  mayEdit,
  onClose,
  onSaved,
}: {
  day: DayRow;
  /** The edit right in the hotel, not the reader's own row (the server checks again). */
  mayEdit: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const t = useTranslations('timesheets');
  const tMine = useTranslations('mytime');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const [sheet, setSheet] = useState<RecordDayView | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!day.recordKey) return;
    let live = true;
    api<RecordDayView>(`/admin/time/records/${day.recordKey}`)
      .then((view) => live && setSheet(view))
      .catch(() => live && setLoadFailed(true));
    return () => {
      live = false;
    };
  }, [day.recordKey]);

  const title = `${day.name} · ${new Intl.DateTimeFormat(locale, { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${day.workDate}T00:00:00Z`))}`;
  const canEdit = mayEdit && (day.recordKey ? Boolean(sheet?.mayEdit) && !sheet?.removed : true);

  return (
    <BottomSheet open onClose={onClose} title={title} subtitle={day.department ?? undefined} closeLabel={tCommon('close')}>
      <div className="flex flex-col gap-4" data-day-sheet={`${day.name} ${day.workDate}`}>
        <dl>
          <FieldRow label={t('planned')}>{day.shift ? `${clock(day.shift.startAt)}–${clock(day.shift.endAt)}` : t('no-shift')}</FieldRow>
        </dl>
        {editing ? (
          <EditForm day={day} sheet={sheet} onCancel={() => setEditing(false)} onSaved={onSaved} />
        ) : (
          <>
            {day.recordKey && !sheet && !loadFailed ? <p className="text-sm text-fg-muted">{tMine('wait')}</p> : null}
            {loadFailed ? <Alert tone="danger" title={tMine('error-generic')} /> : null}
            {sheet ? <Versions sheet={sheet} /> : null}
            {!day.recordKey ? <p className="text-sm text-fg-muted">{t('no-time-text')}</p> : null}
            {sheet && sheet.corrections.length > 0 ? (
              <section className="flex flex-col gap-2">
                <h3 className="text-sm font-semibold">{t('corrections')}</h3>
                <ul className="flex flex-col gap-1 text-sm">
                  {sheet.corrections.map((c) => (
                    <li key={c.id} className="flex flex-wrap items-center gap-2">
                      <Link href={`/time/corrections/${c.id}`} className="font-medium hover:underline">
                        {c.number}
                      </Link>
                      <span className="text-fg-muted">{tMine(TARGET_KEY[c.target as keyof typeof TARGET_KEY] ?? 'target-record')}</span>
                      <Badge tone={c.state === 'PENDING' ? 'info' : c.state === 'APPROVED' ? 'success' : 'neutral'}>
                        {tMine(STATE_KEY[c.state as keyof typeof STATE_KEY])}
                      </Badge>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {canEdit ? <Button onClick={() => setEditing(true)}>{day.recordKey ? t('edit-time') : t('add-time')}</Button> : null}
              {day.recordKey ? <HistoryButton type="TimeRecord" id={day.recordKey} /> : null}
            </div>
          </>
        )}
      </div>
    </BottomSheet>
  );
}

function Versions({ sheet }: { sheet: RecordDayView }) {
  const t = useTranslations('timesheets');
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{t('versions')}</h3>
      {sheet.removed ? <Alert tone="warning" title={t('removed')} /> : null}
      <ol className="flex flex-col gap-2">
        {sheet.versions.map((v) => (
          <li key={v.id} className="rounded-md border border-border px-3 py-2 text-sm" data-version={v.versionNo}>
            <p className="flex flex-wrap justify-between gap-2">
              <span className="font-medium">
                {t(reasonKey(v.reason))}
                {v.correctionNumber ? ` · ${v.correctionNumber}` : ''}
              </span>
              <span className="text-xs text-fg-muted">
                {formatDateTime(new Date(v.createdAt))}
                {v.createdBy ? ` · ${v.createdBy}` : ''}
              </span>
            </p>
            <p className="text-fg-muted">
              {t('version-line', {
                from: clock(v.startAt),
                to: v.endAt ? clock(v.endAt) : t('open'),
                pause: v.pauseMinutes,
              })}
              {v.pauses.length > 0
                ? ` · ${v.pauses.map((p) => `${clock(p.startAt)}–${p.endAt ? clock(p.endAt) : t('open')}`).join(', ')}`
                : ''}
            </p>
          </li>
        ))}
      </ol>
    </section>
  );
}

function EditForm({
  day,
  sheet,
  onCancel,
  onSaved,
}: {
  day: DayRow;
  sheet: RecordDayView | null;
  onCancel: () => void;
  onSaved: (message: string) => void;
}) {
  const t = useTranslations('timesheets');
  const tMine = useTranslations('mytime');
  const current = sheet?.versions[0] ?? null;
  const [start, setStart] = useState(hhmm(current?.startAt ?? day.shift?.startAt));
  const [end, setEnd] = useState(hhmm(current?.endAt ?? (current ? null : day.shift?.endAt)));
  const [pauses, setPauses] = useState<PauseLine[]>(
    (current?.pauses ?? []).map((p) => ({ pauseKey: p.pauseKey, from: hhmm(p.startAt), to: hhmm(p.endAt) })),
  );
  const [remove, setRemove] = useState(false);
  const [cause, setCause] = useState<Cause | ''>('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A missing day gets its record key here, kept until the server answers: the same key sent again without a version
  // answers the change it made (review 11 F-14).
  const newKey = useRef(newId());

  // Review 11 F-05 (D-4): a typed time is built on the day of the session (its start, else the shift's start).
  const baseDay = dayOfMoment(current?.startAt ?? day.shift?.startAt, day.workDate);
  const pauseText = (lines: PauseLine[]) => JSON.stringify(lines.map((p) => [p.pauseKey ?? null, p.from, p.to]));
  const pausesBefore = pauseText((current?.pauses ?? []).map((p) => ({ pauseKey: p.pauseKey, from: hhmm(p.startAt), to: hhmm(p.endAt) })));

  const build = () => {
    if (remove) return { remove: true };
    const startAt = momentOn(baseDay, start);
    if (!startAt) return null;
    const endAt = end ? momentOn(baseDay, end, startAt) : null;
    if (end && !endAt) return null;
    const lines = [];
    for (const p of pauses) {
      const from = momentOn(baseDay, p.from, startAt);
      const to = p.to ? momentOn(baseDay, p.to, from) : null;
      if (!from || (p.to && !to)) return null;
      lines.push({ pauseKey: p.pauseKey, startAt: from.toISOString(), endAt: to ? to.toISOString() : null });
    }
    // Review 11 F-06: of a record that exists, only what was changed is sent (the stored times keep their seconds, and
    // a pause the portal closed follows a new end, F-03). An empty end leaves an open session open; it does not
    // reopen a closed one (checked in `submit`).
    if (!current) return { startAt: startAt.toISOString(), ...(endAt ? { endAt: endAt.toISOString() } : {}), pauses: lines };
    return {
      ...(start !== hhmm(current.startAt) ? { startAt: startAt.toISOString() } : {}),
      ...(endAt && end !== hhmm(current.endAt) ? { endAt: endAt.toISOString() } : {}),
      ...(pauseText(pauses) !== pausesBefore ? { pauses: lines } : {}),
    };
  };

  const submit = async () => {
    if (busy) return;
    const changes = build();
    if (!changes) return setError(tMine('error-time-missing'));
    if (!remove && !end && (!current || current.endAt)) return setError(tMine('error-time-missing'));
    if (!cause) return setError(tMine('error-cause'));
    if (!reason.trim()) return setError(tMine('error-reason'));
    setBusy(true);
    setError(null);
    const key = day.recordKey ?? newKey.current;
    try {
      await api(`/admin/time/records/${key}`, {
        method: 'PUT',
        body: {
          unitId: day.unitId,
          ...(day.recordKey ? { version: current?.versionNo } : { employeeId: day.employeeId, workDate: day.workDate }),
          changes,
          cause,
          reason: reason.trim(),
        },
      });
      onSaved(t('saved', { name: day.name }));
    } catch (failure) {
      setError(tMine(correctionErrorKey(failure)));
      setBusy(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-4"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {error ? <Alert tone="danger" title={error} /> : null}
      {current ? (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className={checkClass} checked={remove} onChange={(e) => setRemove(e.target.checked)} />
          {t('remove-record')}
        </label>
      ) : null}
      {!remove ? (
        <>
          <div className="flex flex-wrap gap-3">
            <div className="flex flex-col gap-1 text-sm">
              <label htmlFor="edit-start">{tMine('start')}</label>
              <TimeField id="edit-start" value={start} onChange={setStart} className="w-32" />
            </div>
            <div className="flex flex-col gap-1 text-sm">
              <label htmlFor="edit-end">{current ? t('end-optional') : tMine('end')}</label>
              <TimeField id="edit-end" value={end} onChange={setEnd} className="w-32" />
            </div>
          </div>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">{t('pauses')}</legend>
            {pauses.map((p, index) => (
              <div key={p.pauseKey ?? `new-${index}`} className="flex flex-wrap items-end gap-3">
                <div className="flex flex-col gap-1 text-sm">
                  <label htmlFor={`edit-pause-${index}-from`}>{tMine('pause-from')}</label>
                  <TimeField
                    id={`edit-pause-${index}-from`}
                    value={p.from}
                    onChange={(value) => setPauses((all) => all.map((x, i) => (i === index ? { ...x, from: value } : x)))}
                    className="w-32"
                  />
                </div>
                <div className="flex flex-col gap-1 text-sm">
                  <label htmlFor={`edit-pause-${index}-to`}>{tMine('pause-to')}</label>
                  <TimeField
                    id={`edit-pause-${index}-to`}
                    value={p.to}
                    onChange={(value) => setPauses((all) => all.map((x, i) => (i === index ? { ...x, to: value } : x)))}
                    className="w-32"
                  />
                </div>
                <Button
                  variant="ghost"
                  aria-label={t('remove-pause')}
                  onClick={() => setPauses((all) => all.filter((_, i) => i !== index))}
                >
                  <Trash2 aria-hidden />
                </Button>
              </div>
            ))}
            <Button variant="outline" className="self-start" onClick={() => setPauses((all) => [...all, { from: '', to: '' }])}>
              <Plus aria-hidden />
              {t('add-pause')}
            </Button>
          </fieldset>
        </>
      ) : null}
      <label className="flex flex-col gap-1 text-sm">
        <span>{t('cause')}</span>
        <select className={selectClass} value={cause} onChange={(e) => setCause(e.target.value as Cause | '')}>
          <option value="">{t('cause-choose')}</option>
          {CAUSES.map((c) => (
            <option key={c} value={c}>
              {tMine(CAUSE_KEY[c])}
            </option>
          ))}
        </select>
      </label>
      {cause === 'EMPLOYEE' ? <p className="text-sm text-fg-muted">{t('cause-employee-note')}</p> : null}
      <label className="flex flex-col gap-1 text-sm">
        <span>{tMine('reason')}</span>
        <textarea className={textareaClass} rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" onClick={onCancel}>
          {tMine('cancel')}
        </Button>
        <Button type="submit" disabled={busy}>
          {t('save')}
        </Button>
      </div>
    </form>
  );
}
