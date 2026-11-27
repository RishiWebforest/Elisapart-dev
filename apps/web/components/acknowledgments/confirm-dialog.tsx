'use client';
// COM-31 Read and understood (frames 112:25124 desktop, 112:25527 phone, overdue 112:25803, deadline
// expired 112:26092, already acknowledged 112:26387). One state "deadline passed – still possible"
// for the frames' two (the spec calls them flags, p. 7); "Confirm" only with the box ticked; the
// confirmed state says when and has only "Close"; a request taken back says so (slice 2d, AK-3).
import type { OpenAction } from '@elisapart/core';
import { Clock } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { checkClass } from '@/components/admin/form';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { api, ApiError } from '@/lib/api';
import { formatDateTime } from '@/lib/format';

type Detail = OpenAction & { state: 'PENDING' | 'ACKNOWLEDGED' | 'CANCELLED'; acknowledgedAt: string | null; late: boolean };

export function ConfirmDialog({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const t = useTranslations('acknowledge');
  const tCommon = useTranslations('common');
  const [detail, setDetail] = useState<Detail | null>(null);
  const [failed, setFailed] = useState(false);
  const [ticked, setTicked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api<Detail>(`/acknowledgments/${id}`).then(
      (answer) => {
        if (alive) setDetail(answer);
      },
      () => {
        if (alive) setFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [id]);

  async function confirm() {
    setBusy(true);
    setProblem(null);
    try {
      await api(`/acknowledgments/${id}/confirm`, { method: 'POST', body: {} });
      onDone();
      onClose();
    } catch (error) {
      setProblem(error instanceof ApiError && error.code === 'NETWORK' ? t('no-connection') : t('failed'));
    } finally {
      setBusy(false);
    }
  }

  const pending = detail?.state === 'PENDING';
  const due = detail?.dueAt ? formatDateTime(new Date(detail.dueAt)) : null;
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('read-and-understood')}
      closeLabel={tCommon('close')}
      footer={
        pending ? (
          <>
            <Button variant="outline" onClick={onClose}>
              {t('later')}
            </Button>
            <Button disabled={!ticked || busy} onClick={() => void confirm()}>
              {t('confirm')}
            </Button>
          </>
        ) : (
          <Button onClick={onClose}>{t('close')}</Button>
        )
      }
    >
      <div className="flex flex-col gap-3" data-confirm-dialog>
        {failed ? <Alert tone="danger" title={t('failed')} /> : null}
        {detail ? (
          <>
            <p className="text-sm text-fg-muted">{t('dialog-subtitle', { title: detail.title, version: detail.version ?? 1 })}</p>
            {detail.state === 'ACKNOWLEDGED' ? (
              <Alert tone="success" title={t('already-title')}>
                {t('already-text', { date: formatDateTime(new Date(detail.acknowledgedAt as string)), late: detail.late ? 'yes' : 'no' })}
              </Alert>
            ) : null}
            {detail.state === 'CANCELLED' ? (
              <Alert tone="neutral" title={t('cancelled-title')}>
                {t('cancelled-text')}
              </Alert>
            ) : null}
            {pending && detail.overdue && due ? (
              <Alert tone="warning" title={t('deadline-passed-title')}>
                {t('deadline-passed-text', { date: due })}
              </Alert>
            ) : null}
            {pending ? <p className="text-sm">{t('dialog-text')}</p> : null}
            {detail.note ? <p className="text-sm">{t('note-from', { name: detail.askedBy, note: detail.note })}</p> : null}
            {due && pending ? (
              <span
                className={`inline-flex w-fit items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${detail.overdue ? 'bg-status-warning-bg text-status-warning-fg' : 'bg-muted text-fg-muted'}`}
              >
                <Clock aria-hidden className="size-3.5" />
                {detail.overdue ? t('deadline-passed-chip', { date: due }) : t('deadline-chip', { date: due })}
              </span>
            ) : null}
            {detail.href ? (
              <Link href={detail.href} className="w-fit text-sm font-medium text-fg-brand hover:underline" onClick={onClose}>
                {t('open-document')}
              </Link>
            ) : null}
            {pending ? (
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className={`${checkClass} mt-0.5`}
                  checked={ticked}
                  onChange={(event) => setTicked(event.target.checked)}
                />
                {t('checkbox')}
              </label>
            ) : null}
            {pending ? <p className="text-xs text-fg-muted">{t('later-hint')}</p> : null}
            {problem ? <Alert tone="danger" title={problem} /> : null}
          </>
        ) : null}
      </div>
    </Dialog>
  );
}
