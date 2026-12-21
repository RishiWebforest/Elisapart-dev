'use client';
// ADM-10 "Korrektur entscheiden" (frames 203:22597, reason required 203:23759, cause changes MAX effect 203:24525,
// approve adjusted 246:45363, withdrawn meanwhile 246:45826; T-20 to T-22). One drawer for ADM-09, DH-04 (plan row 13),
// EMP-07 and My Approvals: the values side by side, the reason, the files; approve, approve adjusted (a time of the
// decider's own) or reject. An approval needs a cause, chosen each time (nothing preset, D-4); with "Mitarbeiter" the
// MAX effect shows before saving (D-6: the person's approved employee-caused corrections of the month in this hotel so
// far, the threshold, and whether the hotel's time module was Live on the day, T-36). An adjusted approval and a
// rejection need a reason. An automatic correction not completed yet is approved only adjusted (T-21).
import type { CorrectionDetail, RecordFiles } from '@elisapart/core';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { selectClass, textareaClass } from '@/components/admin/form';
import { Sheet } from '@/components/admin/sheet';
import { FieldRow } from '@/components/admin/panel';
import { FilesBlock } from '@/components/files/files-block';
import { correctionErrorKey } from '@/components/time/correction-errors';
import { TARGET_KEY } from '@/components/time/correction-keys';
import { dayOfMoment, momentOn, valueText } from '@/components/time/correction-values';
import { OfflineCaptureNote } from '@/components/time/offline-capture';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { TimeField } from '@/components/ui/date-field';
import { api, ApiError } from '@/lib/api';
import { formatTime } from '@/lib/format';

type Outcome = 'APPROVE' | 'APPROVE_ADJUSTED' | 'REJECT';
const CAUSES = ['EMPLOYEE', 'TECHNICAL', 'ADMIN'] as const;
type Cause = (typeof CAUSES)[number];
const OUTCOME_KEY = { APPROVE: 'approve', APPROVE_ADJUSTED: 'approve-adjusted', REJECT: 'reject' } as const;
/** The targets a decider can approve with a time of their own. */
const ONE_TIME = new Set(['WORK_START', 'WORK_END', 'PAUSE_START', 'PAUSE_END']);

/** Review 11 F-11 (D-5): who filled an entry that was open when it was asked. */
const SOURCE_KEY = {
  KIOSK: 'source-kiosk',
  OWN_PHONE: 'source-own-phone',
  HOME_OFFICE_PHONE: 'source-home-office',
  SYSTEM: 'source-system',
  CORRECTION: 'source-correction',
  ADMIN: 'source-admin',
} as const;

const hhmmOf = (raw: unknown, key: 'at' | 'startAt' | 'endAt') => {
  const v = (raw ?? {}) as Record<string, unknown>;
  return typeof v[key] === 'string' ? formatTime(new Date(v[key] as string)) : '';
};

export function DecisionSheet({
  detail,
  onClose,
  onDone,
}: {
  detail: CorrectionDetail;
  onClose: () => void;
  /** After the decision, with the line to show ("Genehmigt", "Abgelehnt"). */
  onDone: (message: string) => void;
}) {
  const t = useTranslations('decide');
  const tMine = useTranslations('mytime');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const c = detail.correction;
  const automatic = c.automatic;
  const asked = c.requestedValue !== null && c.requestedValue !== undefined;
  const adjustable = ONE_TIME.has(c.target) || c.target === 'ADD_PAUSE' || c.target === 'MISSING_RECORD';
  const [outcome, setOutcome] = useState<Outcome>(asked ? 'APPROVE' : 'APPROVE_ADJUSTED');
  const [cause, setCause] = useState<Cause | ''>('');
  const [reason, setReason] = useState('');
  const [at, setAt] = useState(hhmmOf(c.requestedValue, 'at'));
  const [from, setFrom] = useState(hhmmOf(c.requestedValue, 'startAt'));
  const [to, setTo] = useState(hhmmOf(c.requestedValue, 'endAt'));
  const [files, setFiles] = useState<RecordFiles | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [gone, setGone] = useState(false);

  useEffect(() => {
    let live = true;
    api<RecordFiles>(`/records/CorrectionRequest/${c.id}/files`)
      .then((found) => live && setFiles(found))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [c.id]);

  const day = new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${c.workDate}T00:00:00Z`));
  const monthName = new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(new Date(`${c.workDate}T00:00:00Z`));
  const target = tMine(TARGET_KEY[c.target as keyof typeof TARGET_KEY] ?? 'target-record');
  const approving = outcome !== 'REJECT';
  const ordinal = c.employeeCausedInMonth + 1;

  // Review 11 F-11 (D-5): a request about an entry still open when it was asked stays approvable after the entry was
  // filled; the sheet says with what ("Inzwischen: 16:00 (Portal)").
  const meanwhile = (() => {
    if ((c.originalValue as { at?: unknown } | null)?.at !== null || !detail.record) return null;
    const filled =
      c.target === 'WORK_END'
        ? detail.record
        : c.target === 'PAUSE_END'
          ? detail.record.pauses.find((p) => p.pauseKey === c.pauseKey)
          : undefined;
    if (!filled?.endAt) return null;
    const time = valueText({ at: filled.endAt }, tMine('pause'), c.workDate);
    return filled.endSource ? `${time} (${t(SOURCE_KEY[filled.endSource])})` : time;
  })();

  const approvedValue = () => {
    const start = detail.record?.startAt ?? null;
    // Review 11 F-05 (D-4): a typed time is built on the day of the session it changes.
    const base = dayOfMoment(start, c.workDate);
    if (ONE_TIME.has(c.target)) {
      const moment = momentOn(base, at, c.target === 'WORK_START' ? null : start);
      return moment ? { at: moment.toISOString() } : null;
    }
    const a = momentOn(base, from, c.target === 'ADD_PAUSE' ? start : null);
    const b = a ? momentOn(base, to, a) : null;
    if (!a || !b) return null;
    if (c.target === 'ADD_PAUSE') return { startAt: a.toISOString(), endAt: b.toISOString() };
    const pauses = ((c.requestedValue ?? {}) as { pauses?: unknown[] }).pauses ?? [];
    return { startAt: a.toISOString(), endAt: b.toISOString(), pauses };
  };

  const submit = async () => {
    if (busy || gone) return;
    let value: unknown = undefined;
    if (outcome === 'APPROVE_ADJUSTED') {
      value = approvedValue();
      if (!value) return setError(tMine('error-time-missing'));
    }
    if (approving && !cause) return setError(tMine('error-cause'));
    if (outcome !== 'APPROVE' && !reason.trim()) return setError(t('reason-required'));
    setBusy(true);
    setError(null);
    try {
      await api(`/admin/time/corrections/${c.id}/decision`, {
        method: 'POST',
        body: {
          outcome,
          ...(value ? { approvedValue: value } : {}),
          ...(approving ? { cause } : {}),
          ...(reason.trim() ? { reason: reason.trim() } : {}),
          version: c.version,
        },
      });
      onDone(t(approving ? 'done-approved' : 'done-rejected', { number: c.number }));
    } catch (failure) {
      // Frame 246:45826: withdrawn or decided meanwhile; nothing more to decide here.
      if (failure instanceof ApiError && (failure.code === 'ALREADY_DECIDED' || failure.code === 'VERSION_CONFLICT')) setGone(true);
      setError(tMine(correctionErrorKey(failure)));
      setBusy(false);
    }
  };

  const time = (id: string, label: string, value: string, set: (v: string) => void) => (
    <div className="flex flex-col gap-1 text-sm">
      <label htmlFor={id}>{label}</label>
      <TimeField id={id} value={value} onChange={set} className="w-32" />
    </div>
  );

  return (
    <Sheet
      open
      onClose={onClose}
      title={t('title')}
      subtitle={`${c.number} · ${c.name} · ${day} · ${target}`}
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
          <Button type="submit" disabled={busy || gone}>
            {t(OUTCOME_KEY[outcome])}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4" data-decision-sheet={c.number}>
        {gone ? <Alert tone="warning" title={t('gone')} /> : null}
        {error && !gone ? <Alert tone="danger" title={error} /> : null}
        <OfflineCaptureNote detail={detail} />
        <section className="rounded-md border border-border p-4">
          <h3 className="mb-2 text-sm font-semibold">{tMine('original-vs-requested')}</h3>
          <dl>
            <FieldRow label={tMine('original')}>{valueText(c.originalValue, tMine('pause'), c.workDate)}</FieldRow>
            <FieldRow label={tMine('requested')}>
              {asked ? valueText(c.requestedValue, tMine('pause'), c.workDate) : t('not-completed')}
            </FieldRow>
            {meanwhile && c.state === 'PENDING' ? <FieldRow label={t('meanwhile')}>{meanwhile}</FieldRow> : null}
            <FieldRow label={tMine('reason')}>
              {c.reason ? `„${c.reason}“` : c.origin === 'SYSTEM_OFFLINE_CONFLICT' ? t('offline-reason') : automatic ? t('automatic') : '—'}
            </FieldRow>
          </dl>
        </section>
        {files && files.files.length > 0 ? (
          <FilesBlock target={{ recordType: 'CorrectionRequest', recordId: c.id }} subtitle={c.number} initial={files} />
        ) : null}

        <div role="group" aria-label={t('decision')} className="flex flex-wrap gap-2">
          {(['APPROVE', 'APPROVE_ADJUSTED', 'REJECT'] as const)
            .filter((o) => (o === 'APPROVE' ? asked : o === 'APPROVE_ADJUSTED' ? adjustable : true))
            .map((o) => (
              <Button key={o} variant={outcome === o ? 'outline' : 'ghost'} aria-pressed={outcome === o} onClick={() => setOutcome(o)}>
                {t(OUTCOME_KEY[o])}
              </Button>
            ))}
        </div>
        {!asked ? <p className="text-sm text-fg-muted">{t('not-completed-hint')}</p> : null}

        {outcome === 'APPROVE_ADJUSTED' ? (
          <div className="flex flex-wrap gap-3">
            {ONE_TIME.has(c.target) ? time('decide-at', t('approved-time'), at, setAt) : null}
            {!ONE_TIME.has(c.target) ? (
              <>
                {time('decide-from', tMine(c.target === 'ADD_PAUSE' ? 'pause-from' : 'start'), from, setFrom)}
                {time('decide-to', tMine(c.target === 'ADD_PAUSE' ? 'pause-to' : 'end'), to, setTo)}
              </>
            ) : null}
          </div>
        ) : null}

        {approving ? (
          <label className="flex flex-col gap-1 text-sm">
            <span>
              {t('cause')}{' '}
              <span aria-hidden className="text-status-danger-fg">
                *
              </span>
            </span>
            <select className={selectClass} value={cause} onChange={(e) => setCause(e.target.value as Cause | '')}>
              <option value="">{t('cause-choose')}</option>
              {CAUSES.map((value) => (
                <option key={value} value={value}>
                  {t(CAUSE_OPTION[value])}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {approving && cause === 'EMPLOYEE' ? (
          !c.countsForMax ? (
            <Alert tone="neutral" title={t('max-none-title')}>
              {t('max-none-text')}
            </Alert>
          ) : ordinal >= detail.threshold ? (
            <Alert tone="warning" title={t('max-point-title', { ordinal, month: monthName })}>
              {t('max-so-far', { name: c.name, count: c.employeeCausedInMonth, month: monthName })}
            </Alert>
          ) : (
            <Alert tone="info" title={t('max-counts-title', { ordinal, month: monthName })}>
              {t('max-counts-text', { threshold: detail.threshold })}
            </Alert>
          )
        ) : null}
        {approving && cause && cause !== 'EMPLOYEE' ? <p className="text-sm text-fg-muted">{t('max-other-cause')}</p> : null}

        <label className="flex flex-col gap-1 text-sm">
          <span>
            {tMine('reason')}
            {outcome !== 'APPROVE' ? (
              <span aria-hidden className="text-status-danger-fg">
                {' '}
                *
              </span>
            ) : (
              ` ${t('optional')}`
            )}
          </span>
          <textarea className={textareaClass} rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
      </div>
    </Sheet>
  );
}

const CAUSE_OPTION = { EMPLOYEE: 'cause-employee', TECHNICAL: 'cause-technical', ADMIN: 'cause-admin' } as const;
