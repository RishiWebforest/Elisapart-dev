'use client';
// EMP-07 Zeitkorrektur (frames 87:6140 desktop, 87:6458 phone, 87:6646 approved, 87:6838 rejected, 87:7023 withdrawn,
// 87:7206 counts toward MAX) and EMP-06 "auto-created" (87:5572; T-35). Phone first. The request's number and state,
// the original beside what was asked (and what was approved), the reason, the decision with its reason, "−1 MAX-Punkt"
// where the approval reached the threshold (T-22), the files (open while it waits), the history, and "Antrag
// zurückziehen" for the person's own open request (T-19). An automatic request the person has not completed shows the
// completion form instead: the entry is fixed, the person enters the time and a reason, once.
import type { CorrectionDetail, RecordFiles } from '@elisapart/core';
import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Badge, type BadgeTone } from '@/components/admin/badge';
import { textareaClass } from '@/components/admin/form';
import { PageHeader } from '@/components/admin/page-header';
import { FilesBlock } from '@/components/files/files-block';
import { HistoryButton } from '@/components/history/history-panel';
import { AUTOMATIC_KEY, CAUSE_KEY, DECIDED_KEY, STATE_KEY, TARGET_KEY } from '@/components/time/correction-keys';
import { clock, dayOfMoment, momentOn, valueText } from '@/components/time/correction-values';
import { DecisionSheet } from '@/components/time/decision-sheet';
import { OfflineCaptureNote } from '@/components/time/offline-capture';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { TimeField } from '@/components/ui/date-field';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { correctionErrorKey } from '@/components/time/correction-errors';

const TONES: Record<string, BadgeTone> = { PENDING: 'info', APPROVED: 'success', REJECTED: 'danger', WITHDRAWN: 'neutral' };

export function CorrectionPage({ detail, files, sent }: { detail: CorrectionDetail; files: RecordFiles; sent: boolean }) {
  const t = useTranslations('mytime');
  const locale = useLocale();
  const router = useRouter();
  const c = detail.correction;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(sent ? t('sent') : null);
  const [deciding, setDeciding] = useState(false);
  const tDecide = useTranslations('decide');
  const day = new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${c.workDate}T00:00:00Z`));
  const target = t(TARGET_KEY[c.target]);
  const pause = t('pause');

  if (detail.mayComplete) return <Complete detail={detail} day={day} />;

  const monthName = new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(new Date(`${c.workDate}T00:00:00Z`));
  const costsPoint =
    c.state === 'APPROVED' && c.cause === 'EMPLOYEE' && c.countsForMax && (c.employeeCausedOrdinal ?? 0) >= detail.threshold;
  const adjusted =
    c.state === 'APPROVED' && c.approvedValue !== null && JSON.stringify(c.approvedValue) !== JSON.stringify(c.requestedValue);

  async function withdraw() {
    setBusy(true);
    setError(null);
    try {
      await api(`/time/corrections/${c.id}/withdraw`, { body: { version: c.version } });
      setDone(t('withdrawn-done'));
      router.refresh();
    } catch (failure) {
      setError(t(correctionErrorKey(failure)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <PageHeader
        title={t('detail-title', { date: day })}
        subtitle={t(c.automatic ? 'detail-subtitle-automatic' : 'detail-subtitle', { target, at: formatDateTime(new Date(c.createdAt)) })}
      />
      {done ? <Alert tone="success" title={done} /> : null}
      {error ? <Alert tone="danger" title={error} /> : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm text-fg-muted">{c.number}</span>
        <span className="flex items-center gap-2">
          {costsPoint ? <Badge tone="warning">{t('max-badge')}</Badge> : null}
          <Badge tone={TONES[c.state] ?? 'neutral'}>{t(STATE_KEY[c.state])}</Badge>
        </span>
      </div>
      {!detail.mine ? (
        <p className="text-sm text-fg-muted">
          {c.name}
          {c.department ? ` · ${c.department}` : ''}
        </p>
      ) : null}
      {costsPoint ? (
        <Alert tone="warning" title={t('max-title', { ordinal: c.employeeCausedOrdinal ?? 0, month: monthName })}>
          {t('max-text', { threshold: detail.threshold })}
        </Alert>
      ) : null}
      {c.provesOnTime && c.state === 'APPROVED' ? <Alert tone="success" title={t('proves-on-time')} /> : null}
      <OfflineCaptureNote detail={detail} />

      <section
        aria-label={t('original-vs-requested')}
        className="flex flex-wrap items-center gap-4 rounded-md border border-border bg-surface p-4"
      >
        <Value label={t('original')} value={valueText(c.originalValue, pause, c.workDate)} muted />
        <ArrowRight className="size-4 text-fg-muted" aria-hidden />
        <Value label={t('requested')} value={valueText(c.requestedValue, pause, c.workDate)} strong={!adjusted} />
        {adjusted ? (
          <>
            <ArrowRight className="size-4 text-fg-muted" aria-hidden />
            <Value label={t('approved')} value={valueText(c.approvedValue, pause, c.workDate)} strong />
          </>
        ) : null}
      </section>

      {c.reason ? (
        <section className="flex flex-col gap-2 rounded-md border border-border bg-surface p-4">
          <h2 className="text-xs text-fg-muted">{t('reason')}</h2>
          <p className="whitespace-pre-line text-sm">{c.reason}</p>
        </section>
      ) : null}

      {c.state === 'APPROVED' || c.state === 'REJECTED' ? (
        <section className="flex flex-col gap-2 rounded-md border border-border bg-surface p-4" data-decision={c.state}>
          <h2 className="text-xs text-fg-muted">{t('decision')}</h2>
          <p className="text-sm">
            {t(DECIDED_KEY[c.state], { at: c.decidedAt ? formatDateTime(new Date(c.decidedAt)) : '' })}
            {c.cause ? ` · ${t(CAUSE_KEY[c.cause])}` : ''}
          </p>
          {c.decisionReason ? <p className="whitespace-pre-line text-sm">{c.decisionReason}</p> : null}
        </section>
      ) : null}

      <FilesBlock target={{ recordType: 'CorrectionRequest', recordId: c.id }} subtitle={`${c.number} · ${day}`} initial={files} />

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
        <HistoryButton type="CorrectionRequest" id={c.id} />
        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          {detail.mine ? (
            <Link
              href={`/time/records?month=${c.workDate.slice(0, 7)}`}
              className="inline-flex h-11 items-center justify-center rounded-md px-4 text-sm font-medium hover:bg-muted md:h-10"
            >
              {t('to-records')}
            </Link>
          ) : null}
          {detail.mayWithdraw ? (
            <Button variant="outline" onClick={withdraw} disabled={busy}>
              {busy ? t('wait') : t('withdraw')}
            </Button>
          ) : null}
          {c.mayDecide ? <Button onClick={() => setDeciding(true)}>{tDecide('decide-here')}</Button> : null}
        </div>
      </div>
      {deciding ? (
        <DecisionSheet
          detail={detail}
          onClose={() => setDeciding(false)}
          onDone={(message) => {
            setDeciding(false);
            setDone(message);
            router.refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function Value({ label, value, muted, strong }: { label: string; value: string; muted?: boolean; strong?: boolean }) {
  return (
    <div className="flex min-w-24 flex-col gap-1">
      <span className="text-xs text-fg-muted">{label}</span>
      <span className={strong ? 'text-lg font-semibold' : muted ? 'text-lg text-fg-muted' : 'text-lg'}>{value}</span>
    </div>
  );
}

/** EMP-06 "auto-created" (T-35): the entry is fixed; the person enters the time and the reason, once. */
function Complete({ detail, day }: { detail: CorrectionDetail; day: string }) {
  const t = useTranslations('mytime');
  const router = useRouter();
  const c = detail.correction;
  const [at, setAt] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const portalTime = valueText(c.originalValue, t('pause'), c.workDate);
  const notBefore = detail.record?.startAt ?? null;
  const automatic = AUTOMATIC_KEY[c.origin as keyof typeof AUTOMATIC_KEY] ?? AUTOMATIC_KEY.SYSTEM_STALE_SESSION;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const moment = momentOn(dayOfMoment(notBefore, c.workDate), at, notBefore);
    if (!moment) return setError(t('error-time-missing'));
    if (!reason.trim()) return setError(t('error-reason'));
    setBusy(true);
    setError(null);
    try {
      await api(`/time/corrections/${c.id}/complete`, {
        body: { requestedValue: { at: moment.toISOString() }, reason: reason.trim(), version: c.version },
      });
      router.replace(`/time/corrections/${c.id}?sent=1`);
      router.refresh();
    } catch (failure) {
      setError(t(correctionErrorKey(failure)));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex max-w-2xl flex-col gap-4" noValidate>
      <PageHeader title={t(automatic.title)} subtitle={`${day} · ${t(TARGET_KEY[c.target])} · ${t('automatic')}`} />
      <div className="flex items-center gap-2">
        <Badge tone="info">{t(STATE_KEY.PENDING)}</Badge>
        <span className="text-sm text-fg-muted">{c.number}</span>
      </div>
      <Alert tone="neutral" title={t('auto-info-title')}>
        {t(automatic.info, { time: portalTime })}
      </Alert>
      {error ? <Alert tone="danger" title={error} /> : null}
      <section
        aria-label={t('original-vs-requested')}
        className="flex flex-wrap items-center gap-4 rounded-md border border-border bg-surface p-4"
      >
        <Value label={t('original')} value={c.origin === 'SYSTEM_FORGOTTEN_PAUSE' ? '—' : portalTime} muted />
        <ArrowRight className="size-4 text-fg-muted" aria-hidden />
        <div className="flex flex-col gap-1 text-sm">
          <label htmlFor="complete-at">{t('requested')}</label>
          <TimeField id="complete-at" value={at} onChange={setAt} className="w-32" />
        </div>
      </section>
      <p className="text-sm text-fg-muted">
        {t('session-line', {
          from: clock(detail.record?.startAt),
          to: detail.record?.endAt ? clock(detail.record.endAt) : '…',
        })}
      </p>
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
          maxLength={500}
          required
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className={textareaClass}
        />
        <span className="self-end text-xs text-fg-muted">{reason.length} / 500</span>
      </label>
      <div className="flex justify-end">
        <Button type="submit" disabled={busy}>
          {busy ? t('wait') : t('complete')}
        </Button>
      </div>
    </form>
  );
}
