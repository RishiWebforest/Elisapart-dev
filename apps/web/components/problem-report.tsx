'use client';
// COM-22 Report a problem (slice 2g part 3; RP-1 to RP-6, decisions D-10 to D-12). Area, page and time
// are filled in, and the error page's reference when opened from one; the person describes what happened
// and may tick a screenshot of the page behind (off by default, shown before sending). Sent under an id
// made here, so sending twice gives one report; without a connection the text stays and can be sent
// again (no device queue before step 6). Opened from the account menu, the error page and a failed
// export, through the event `elisapart:report-problem`.
import { domToJpeg } from 'modern-screenshot';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/label';
import { textareaClass } from '@/components/admin/form';
import { api, ApiError } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { newId } from '@/lib/ids';

export const REPORT_EVENT = 'elisapart:report-problem';

/** Opens the dialog from anywhere in the portal, with the error page's reference when there is one. */
export function openProblemReport(errorReference?: string | null): void {
  window.dispatchEvent(new CustomEvent(REPORT_EVENT, { detail: { errorReference: errorReference ?? null } }));
}

export interface ReportContext {
  area: string;
  page: string;
  errorReference: string | null;
  activeUnitId: string | null;
}

type Phase = 'form' | 'sending' | 'sent' | 'failed';

export function ProblemReportDialog({ context, onClose }: { context: ReportContext | null; onClose: () => void }) {
  const t = useTranslations('problems');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  // A new report each time the dialog opens: its id, its time.
  const [opened] = useState(() => ({ id: newId(), at: new Date() }));
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [shotWanted, setShotWanted] = useState(false);
  const [shot, setShot] = useState<{ dataUrl: string; base64: string } | null>(null);
  const [shotProblem, setShotProblem] = useState(false);
  const [phase, setPhase] = useState<Phase>('form');
  const [sent, setSent] = useState<{ reference: string; sentAt: string } | null>(null);
  if (!context) return null;

  /** The page behind the dialog, as a JPEG small enough to send (RP-3). */
  async function takeShot(next: boolean) {
    setShotWanted(next);
    setShotProblem(false);
    if (!next) return setShot(null);
    try {
      const settings = await api<{ maxScreenshotBytes: number }>('/problem-reports/settings', { background: true });
      for (const scale of [1, 0.6, 0.35]) {
        const dataUrl = await domToJpeg(document.body, {
          scale,
          quality: 0.75,
          filter: (node) => !(node instanceof Element && node.closest('[data-problem-dialog]')),
        });
        const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
        if (base64.length * 0.75 <= settings.maxScreenshotBytes) return setShot({ dataUrl, base64 });
      }
      setShotProblem(true);
      setShotWanted(false);
    } catch {
      setShotProblem(true);
      setShotWanted(false);
    }
  }

  async function send() {
    if (description.trim().length < 10) return setError(t('describe'));
    setError(null);
    setPhase('sending');
    try {
      const report = await api<{ reference: string; sentAt: string }>(`/problem-reports/${opened.id}`, {
        method: 'PUT',
        body: {
          area: context?.area ?? '',
          page: context?.page ?? '/',
          occurredAt: opened.at.toISOString(),
          description: description.trim(),
          errorReference: context?.errorReference ?? null,
          screenshot: shot ? { type: 'image/jpeg', base64: shot.base64 } : null,
          context: {
            viewport: `${window.innerWidth}x${window.innerHeight}`,
            language: locale,
            online: navigator.onLine,
            userAgent: navigator.userAgent.slice(0, 300),
          },
          activeUnitId: context?.activeUnitId ?? null,
        },
      });
      setSent(report);
      setPhase('sent');
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === 'VALIDATION_ERROR') {
        setError(t('describe'));
        setPhase('form');
      } else if (failure instanceof ApiError && failure.code === 'PROBLEM_REPORT_LIMIT') {
        // RP-7: the person's reports of the day are used up; the server names the limit.
        setError(t('limit', { count: Number(failure.details[0]?.code) || 0 }));
        setPhase('form');
      } else setPhase('failed');
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={phase === 'sent' ? t('sent-title') : t('title')}
      closeLabel={tCommon('close')}
      className="max-w-[560px]"
      footer={
        phase === 'sent' ? (
          <div className="flex justify-end">
            <Button onClick={onClose}>{tCommon('close')}</Button>
          </div>
        ) : (
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={onClose}>
              {tCommon('cancel')}
            </Button>
            <Button onClick={() => void send()} disabled={phase === 'sending'}>
              {phase === 'failed' ? t('resend') : t('send')}
            </Button>
          </div>
        )
      }
    >
      <div data-problem-dialog className="flex flex-col gap-4">
        {phase === 'sent' && sent ? (
          <>
            <p className="text-sm">{t('sent-text')}</p>
            <dl className="grid grid-cols-[8rem_1fr] gap-y-2 text-sm">
              <dt className="text-fg-muted">{t('reference')}</dt>
              <dd className="font-medium" data-testid="report-reference">
                {sent.reference}
              </dd>
              <dt className="text-fg-muted">{t('sent-at')}</dt>
              <dd>{formatDateTime(new Date(sent.sentAt))}</dd>
              <dt className="text-fg-muted">{t('to')}</dt>
              <dd>{t('to-system-administration')}</dd>
            </dl>
          </>
        ) : (
          <>
            <p className="text-sm text-fg-muted">{t('subtitle')}</p>
            {phase === 'failed' ? (
              <Alert tone="danger" title={t('failed-title')}>
                {navigator.onLine ? t('failed-text') : t('offline-text')}
              </Alert>
            ) : null}
            <dl className="grid grid-cols-[8rem_1fr] gap-y-2 text-sm">
              <dt className="text-fg-muted">{t('area')}</dt>
              <dd>{context.area}</dd>
              <dt className="text-fg-muted">{t('page')}</dt>
              <dd className="break-all">{context.page}</dd>
              <dt className="text-fg-muted">{t('time')}</dt>
              <dd>{formatDateTime(opened.at)}</dd>
              <dt className="text-fg-muted">{t('error-reference')}</dt>
              <dd className="break-all">{context.errorReference ?? t('none')}</dd>
            </dl>
            <Field label={`${t('what-happened')} *`} htmlFor="problem-description" error={error ?? undefined}>
              <textarea
                id="problem-description"
                className={textareaClass}
                rows={4}
                maxLength={2000}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </Field>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 accent-[var(--color-primary)]"
                checked={shotWanted}
                onChange={(e) => void takeShot(e.target.checked)}
              />
              {t('attach-screenshot')}
            </label>
            {shotProblem ? <p className="text-xs text-status-danger-fg">{t('screenshot-failed')}</p> : null}
            {shot ? (
              /* eslint-disable-next-line @next/next/no-img-element -- a picture made here, shown before sending */
              <img
                src={shot.dataUrl}
                alt={t('screenshot-preview')}
                className="max-h-48 w-auto self-start rounded-sm border border-border"
              />
            ) : null}
            <p className="text-xs text-fg-muted">{t('screenshot-note')}</p>
          </>
        )}
      </div>
    </Dialog>
  );
}
