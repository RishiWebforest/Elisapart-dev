'use client';
// RE-4 (build step 3, part 3): on Home, the representations the person runs now, with the represented
// person's open tasks; "Take over" makes the person responsible for the task (it stays with them afterwards).
import type { MyRepresentation } from '@elisapart/core';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Panel } from '@/components/admin/panel';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';

export function MyRepresentations({ rows }: { rows: MyRepresentation[] }) {
  const t = useTranslations('representation');
  const tUsers = useTranslations('users');
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState(false);

  async function takeOver(representationId: string, taskId: string) {
    setBusy(taskId);
    setProblem(false);
    try {
      await api(`/account/representations/${representationId}/tasks/${taskId}/take-over`, { method: 'POST' });
      router.refresh();
    } catch {
      setProblem(true);
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      {problem ? <Alert tone="danger" title={tUsers('error')} /> : null}
      {rows.map((row) => (
        <Panel key={row.id} title={t('you-represent', { name: row.principal.name })}>
          <p className="text-sm text-fg-muted">
            {row.endsAt ? t('until-time', { time: formatDateTime(new Date(row.endsAt)) }) : t('until-ended')}
          </p>
          {row.tasks.length === 0 ? <p className="text-sm text-fg-muted">{t('no-open-tasks', { name: row.principal.name })}</p> : null}
          <ul className="flex flex-col gap-2" data-represented-tasks>
            {row.tasks.map((task) => (
              <li key={task.id} className="flex flex-wrap items-center gap-3 rounded-md border border-border px-4 py-3">
                <div className="min-w-0 flex-1">
                  <Link href={`/tasks/${task.id}`} className="font-medium text-fg-brand hover:underline">
                    {task.title}
                  </Link>
                  <p className="text-xs text-fg-muted">
                    {task.number} · {t('for-name', { name: row.principal.name })}
                  </p>
                </div>
                <Button variant="outline" size="small" disabled={busy !== null} onClick={() => void takeOver(row.id, task.id)}>
                  {t('take-over')}
                </Button>
              </li>
            ))}
          </ul>
        </Panel>
      ))}
    </>
  );
}
