'use client';
// ADM-07 "Dienst beenden (Zeitkorrektur)" (part 3, slice 3d-2; T-24): who may change the hotel's records ends a session
// someone forgot to end, with the end time, a cause chosen each time (D-4) and a reason. The change is an admin's
// correction of the record (`PUT /admin/time/records/:recordKey` with the record's current version); an open pause ends
// with it and the person is told. The person's own session is refused by the service.
import type { BoardRow, RecordDayView } from '@elisapart/core';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { selectClass, textareaClass } from '@/components/admin/form';
import { Sheet } from '@/components/admin/sheet';
import { correctionErrorKey } from '@/components/time/correction-errors';
import { dayOfMoment, momentOn } from '@/components/time/correction-values';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { TimeField } from '@/components/ui/date-field';
import { api } from '@/lib/api';
import { formatTime } from '@/lib/format';

const CAUSES = ['EMPLOYEE', 'TECHNICAL', 'ADMIN'] as const;
type Cause = (typeof CAUSES)[number];
const CAUSE_OPTION = { EMPLOYEE: 'cause-employee', TECHNICAL: 'cause-technical', ADMIN: 'cause-admin' } as const;

export function EndSessionSheet({
  row,
  unitId,
  onClose,
  onDone,
}: {
  row: BoardRow & { recordKey: string };
  unitId: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const t = useTranslations('livestatus');
  const tDecide = useTranslations('decide');
  const tMine = useTranslations('mytime');
  const tCommon = useTranslations('common');
  const [sheet, setSheet] = useState<RecordDayView | null>(null);
  const [end, setEnd] = useState(row.shift ? formatTime(new Date(row.shift.endAt)) : formatTime(new Date()));
  const [cause, setCause] = useState<Cause | ''>('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api<RecordDayView>(`/admin/time/records/${row.recordKey}`)
      .then((found) => live && setSheet(found))
      .catch((failure: unknown) => live && setError(tMine(correctionErrorKey(failure))));
    return () => {
      live = false;
    };
  }, [row.recordKey, tMine]);

  const submit = async () => {
    const current = sheet?.versions[0];
    if (busy || !sheet || !current) return;
    const endAt = momentOn(dayOfMoment(current.startAt, sheet.workDate), end, current.startAt);
    if (!endAt) return setError(tMine('error-time-missing'));
    if (!cause) return setError(tMine('error-cause'));
    if (!reason.trim()) return setError(tMine('error-reason'));
    setBusy(true);
    setError(null);
    try {
      await api(`/admin/time/records/${row.recordKey}`, {
        method: 'PUT',
        body: { unitId, version: current.versionNo, changes: { endAt: endAt.toISOString() }, cause, reason: reason.trim() },
      });
      onDone(t('session-ended', { name: row.name }));
    } catch (failure) {
      setError(tMine(correctionErrorKey(failure)));
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title={t('end-session')}
      subtitle={row.name}
      closeLabel={tCommon('close')}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {tMine('cancel')}
          </Button>
          <Button type="submit" disabled={busy || !sheet}>
            {t('end-session-save')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4" data-end-session={row.name}>
        {error ? <Alert tone="danger" title={error} /> : null}
        {sheet?.versions[0] ? (
          <p className="text-sm text-fg-muted">{t('end-session-since', { time: formatTime(new Date(sheet.versions[0].startAt)) })}</p>
        ) : null}
        <div className="flex flex-col gap-1 text-sm">
          <label htmlFor="end-session-at">{t('end-session-at')}</label>
          <TimeField id="end-session-at" value={end} onChange={setEnd} className="w-32" />
        </div>
        <label className="flex flex-col gap-1 text-sm">
          <span>{tDecide('cause')}</span>
          <select className={selectClass} value={cause} onChange={(e) => setCause(e.target.value as Cause | '')}>
            <option value="">{tDecide('cause-choose')}</option>
            {CAUSES.map((value) => (
              <option key={value} value={value}>
                {tDecide(CAUSE_OPTION[value])}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span>{tMine('reason')}</span>
          <textarea className={textareaClass} rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
      </div>
    </Sheet>
  );
}
