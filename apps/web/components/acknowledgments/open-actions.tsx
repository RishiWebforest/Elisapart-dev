'use client';
// "Open actions" on Home (the open actions of EMP-01 and ADM-01; slice 2d, AK-2): the person's open
// requests to confirm, overdue first. A message about a request opens Home with `?confirm=<id>`, which
// opens its dialog at once. Nothing open: the card is not shown.
import type { OpenAction } from '@elisapart/core';
import { FileCheck } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { formatDateTime } from '@/lib/format';
import { ConfirmDialog } from './confirm-dialog';

export function OpenActions({ initial, openId }: { initial: OpenAction[]; openId: string | null }) {
  const t = useTranslations('acknowledge');
  const router = useRouter();
  const [open, setOpen] = useState<string | null>(openId);
  if (initial.length === 0 && !open) return null;
  return (
    <section className="flex flex-col gap-3" data-open-actions>
      {initial.length > 0 ? (
        <>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-base font-semibold">{t('open-actions')}</h2>
            <p className="text-sm text-fg-muted">{t('open-actions-count', { count: initial.length })}</p>
          </div>
          <ul className="flex flex-col gap-2">
            {initial.map((action) => (
              <li
                key={action.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-surface px-4 py-3"
              >
                <FileCheck aria-hidden className="size-5 text-fg-brand" />
                <span className="min-w-0 flex-1 basis-48">
                  <span className="line-clamp-2 font-medium">{t('confirm-item', { title: action.title })}</span>
                  <span className="block truncate text-xs text-fg-muted">
                    {t('asked-by', { name: action.askedBy, date: formatDateTime(new Date(action.askedAt)) })}
                  </span>
                </span>
                {action.dueAt ? (
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-medium ${action.overdue ? 'bg-status-warning-bg text-status-warning-fg' : 'bg-muted text-fg-muted'}`}
                  >
                    {action.overdue
                      ? t('deadline-passed-chip', { date: formatDateTime(new Date(action.dueAt)) })
                      : t('deadline-chip', { date: formatDateTime(new Date(action.dueAt)) })}
                  </span>
                ) : null}
                <Button size="small" variant="outline" onClick={() => setOpen(action.id)}>
                  {t('open')}
                </Button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {open ? (
        <ConfirmDialog
          id={open}
          onClose={() => {
            setOpen(null);
            if (openId) router.replace('/');
          }}
          onDone={() => router.refresh()}
        />
      ) : null}
    </section>
  );
}
