'use client';
// COM-33 Return summary (build step 3, part 3; RS-1, RS-2): what happened while the person was
// represented, shown before Home until it is confirmed.
import type { ReturnSummaryView } from '@elisapart/core';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Panel } from '@/components/admin/panel';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';

export function ReturnSummary({ summary }: { summary: ReturnSummaryView }) {
  const t = useTranslations('representation');
  const tUsers = useTranslations('users');
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(false);

  async function confirm() {
    setBusy(true);
    setProblem(false);
    try {
      await api(`/account/return-summary/${summary.id}/acknowledge`, { method: 'POST' });
      router.refresh();
    } catch {
      setProblem(true);
      setBusy(false);
    }
  }

  const list = (rows: ReturnSummaryView['takenOver']) => (
    <ul className="flex flex-col gap-1 text-sm">
      {rows.map((row) => (
        <li key={`${row.type}:${row.id}`}>
          {row.type === 'Task' ? (
            <Link href={`/tasks/${row.id}`} className="text-fg-brand hover:underline">
              {row.summary}
            </Link>
          ) : (
            row.summary
          )}
        </li>
      ))}
    </ul>
  );
  return (
    <div className="flex max-w-2xl flex-col gap-6" data-return-summary>
      <h1 className="text-2xl font-semibold">{t('welcome-back')}</h1>
      {problem ? <Alert tone="danger" title={tUsers('error')} /> : null}
      <Panel title={t('summary-title')}>
        <p className="text-sm text-fg-muted">
          {t('summary-period', {
            from: formatDateTime(new Date(summary.periodFrom)),
            until: formatDateTime(new Date(summary.periodTo)),
            name: summary.substitute,
          })}
        </p>
        {summary.takenOver.length > 0 ? (
          <section className="flex flex-col gap-2">
            <h2 className="text-sm font-semibold">{t('summary-taken-over', { name: summary.substitute })}</h2>
            {list(summary.takenOver)}
          </section>
        ) : null}
        {summary.actions.length > 0 ? (
          <section className="flex flex-col gap-2">
            <h2 className="text-sm font-semibold">{t('summary-actions')}</h2>
            {list(summary.actions)}
          </section>
        ) : null}
        <div>
          <Button disabled={busy} onClick={() => void confirm()}>
            {t('confirm')}
          </Button>
        </div>
      </Panel>
    </div>
  );
}
