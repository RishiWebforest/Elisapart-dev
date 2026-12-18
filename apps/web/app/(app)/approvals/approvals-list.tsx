'use client';
// COM-13 My Approvals and COM-14 Approval decision. The list: what waits for the person's decision,
// newest first, with a kind filter and its counts, "Open" per row, "nothing waiting". The decision opens
// the source's own drawer (a local list value: the review sheet of SA-08, the same rule, AP-3). A request
// decided meanwhile reads "already decided", one whose record went away "no longer needed" (AP-4).
// Left: "acting as substitute" (build step 3); the other kinds come with their modules.
import type { ApprovalDetail, ApprovalList, ApprovalRow, CorrectionDetail, MasterValueDetail } from '@elisapart/core';
import { Stamp } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { ListEmpty } from '@/components/admin/list-empty';
import { More, useMore } from '@/components/admin/more';
import { PageHeader } from '@/components/admin/page-header';
import { Sheet } from '@/components/admin/sheet';
import { ValueSheet } from '@/components/masterdata/master-data';
import { DecisionSheet } from '@/components/time/decision-sheet';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { api, apiPage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDateTime } from '@/lib/format';

const KINDS = ['masterdata.local-value', 'time.correction'] as const;

export function ApprovalsList({ initial, source, open }: { initial: ApprovalList; source: string | null; open: string | null }) {
  const t = useTranslations('approvals');
  const router = useRouter();
  const [opened, setOpened] = useState<string | null>(open);
  const { rows, more } = useMore(initial.items, initial.nextCursor, async (cursor: string) => {
    const params = new URLSearchParams({ cursor });
    if (source) params.set('source', source);
    const page = await apiPage<{ items: ApprovalRow[] }>(`/approvals?${params.toString()}`);
    return { data: page.data.items, meta: page.meta };
  });
  const kindLabel = (key: string) =>
    key === 'masterdata.local-value' ? t('kind-local-value') : key === 'time.correction' ? t('kind-time-correction') : key;
  const href = (key: string | null) => (key ? `/approvals?source=${encodeURIComponent(key)}` : '/approvals');
  const done = () => {
    setOpened(null);
    router.replace(href(source));
    router.refresh();
  };

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <PageHeader title={t('title')} subtitle={initial.total > 0 ? t('subtitle', { count: initial.total }) : t('subtitle-none')} />
      {initial.total > 0 ? (
        <div role="group" aria-label={t('kind-filter')} className="flex flex-wrap gap-2">
          {[null, ...KINDS].map((key) => {
            const count = key ? (initial.counts[key] ?? 0) : initial.total;
            const active = (key ?? null) === source;
            return (
              <button
                key={key ?? 'all'}
                type="button"
                aria-pressed={active}
                onClick={() => router.push(href(key))}
                className={cn(
                  'h-11 rounded-full border px-4 text-sm md:h-9',
                  active ? 'border-secondary bg-secondary text-fg-on-brand' : 'border-border-control bg-surface text-fg hover:bg-muted',
                )}
              >
                {key ? kindLabel(key) : t('kind-all')} ({count})
              </button>
            );
          })}
        </div>
      ) : null}

      {rows.length === 0 ? <ListEmpty on="page" icon={Stamp} title={t('empty')} /> : null}
      <ul className="flex flex-col gap-2 empty:hidden">
        {rows.map((row) => (
          <li
            key={row.id}
            data-approval={row.id}
            className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-surface px-4 py-3"
          >
            <div className="min-w-0 flex-1 basis-48">
              <p className="text-xs font-medium text-fg-muted">{kindLabel(row.source)}</p>
              <p className="line-clamp-2 font-medium">{row.summary}</p>
              <p className="truncate text-xs text-fg-muted">
                {[row.unit?.shortName, row.requestedBy, formatDateTime(new Date(row.requestedAt))].filter(Boolean).join(' · ')}
              </p>
            </div>
            <Button variant="outline" onClick={() => setOpened(row.id)}>
              {t('open')}
            </Button>
          </li>
        ))}
      </ul>
      <More more={more} />
      {opened ? <ApprovalDecision id={opened} onClose={() => setOpened(null)} onDone={done} /> : null}
    </div>
  );
}

/** COM-14: the request, and the source's own way to decide it. */
function ApprovalDecision({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const t = useTranslations('approvals');
  const tCommon = useTranslations('common');
  const [request, setRequest] = useState<ApprovalDetail | null>(null);
  const [value, setValue] = useState<MasterValueDetail | null>(null);
  const [correction, setCorrection] = useState<CorrectionDetail | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let stale = false;
    (async () => {
      const found = await api<ApprovalDetail>(`/approvals/${id}`);
      if (stale) return;
      setRequest(found);
      if (found.may.decide && found.source === 'masterdata.local-value') {
        const detail = await api<MasterValueDetail>(`/master-values/${found.entityId}`);
        if (!stale) setValue(detail);
      }
      // Step 6, part 3: a time correction is decided in ADM-10's drawer (T-39).
      if (found.may.decide && found.source === 'time.correction') {
        const detail = await api<CorrectionDetail>(`/time/corrections/${found.entityId}`);
        if (!stale) setCorrection(detail);
      }
    })().catch(() => (stale ? undefined : setFailed(true)));
    return () => {
      stale = true;
    };
  }, [id]);

  if (request && value && request.may.decide) return <ValueSheet mode="central" value={value} onClose={onClose} onDone={onDone} />;
  if (request && correction && request.may.decide && correction.correction.mayDecide)
    return <DecisionSheet detail={correction} onClose={onClose} onDone={() => onDone()} />;
  const outcome = (word: string | null) =>
    word === 'MERGED'
      ? t('outcome-merged')
      : word === 'KEPT_LOCAL'
        ? t('outcome-kept')
        : word === 'ADOPTED'
          ? t('outcome-adopted')
          : (word ?? '');
  return (
    <Sheet
      open
      onClose={onClose}
      title={request?.summary ?? t('title')}
      subtitle={request?.unit ? request.unit.shortName : undefined}
      closeLabel={tCommon('close')}
      onSubmit={(event) => {
        event.preventDefault();
        onClose();
      }}
      footer={
        <Button variant="outline" onClick={onClose}>
          {tCommon('close')}
        </Button>
      }
    >
      {failed ? <Alert tone="danger" title={t('not-found')} /> : null}
      {request && request.status === 'CANCELLED' ? (
        <Alert tone="neutral" title={t('no-longer-needed')}>
          {t('no-longer-needed-hint')}
        </Alert>
      ) : null}
      {request && request.status !== 'CANCELLED' && request.status !== 'FOR_APPROVAL' ? (
        <Alert
          tone="neutral"
          title={t('already-decided', {
            name: request.decidedBy ?? '',
            date: request.decidedAt ? formatDateTime(new Date(request.decidedAt)) : '',
          })}
        >
          {outcome(request.outcome)}
          {request.reason ? ` · ${request.reason}` : ''}
        </Alert>
      ) : null}
    </Sheet>
  );
}
