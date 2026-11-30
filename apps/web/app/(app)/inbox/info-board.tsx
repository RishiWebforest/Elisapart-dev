'use client';
// COM-07 Info Board. States: base (pinned mandatory messages, groups by day, unread dot, time and
// area under each line), all read, empty, "Load more". Opening a message marks it read and leads to its
// record. In a view as another person the board is shown and nothing is marked (NT-8).
// Later: the bundle card (part 2b-2), "Read and confirm" (slice 2d), approvals (slice 2e).
import type { InfoBoard, InfoBoardItem } from '@elisapart/core';
import { Bell, CheckCheck, CircleCheck, Inbox, ListTree, ShieldAlert, TriangleAlert, UserRound, type LucideIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ListEmpty } from '@/components/admin/list-empty';
import { More, useMore } from '@/components/admin/more';
import { PageHeader } from '@/components/admin/page-header';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { api, apiPage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDate, formatTime } from '@/lib/format';

type Board = Omit<InfoBoard, 'nextCursor'> & { nextCursor: string | null };

const ICONS: Record<string, LucideIcon> = {
  tasks: CircleCheck,
  account: UserRound,
  security: ShieldAlert,
  masterdata: ListTree,
  system: Bell,
};

export function InfoBoardView({ board, viewing }: { board: Board; viewing: boolean }) {
  const t = useTranslations('inbox');
  const router = useRouter();
  const [read, setRead] = useState<Set<string>>(new Set());
  const [problem, setProblem] = useState(false);
  const [busy, setBusy] = useState(false);
  const more = useMore(board.items, board.nextCursor, async (cursor) => {
    const page = await apiPage<Board>(`/notifications?cursor=${encodeURIComponent(cursor)}`);
    return { data: page.data.items, meta: page.meta };
  });
  const isRead = (item: InfoBoardItem) => item.read || read.has(item.id);
  // The time the page was loaded, kept: "today" must not change between the server's and the browser's render.
  const [loadedAt] = useState(() => Date.now());
  const today = formatDate(new Date(loadedAt));
  const yesterday = formatDate(new Date(loadedAt - 86_400_000));
  const dayLabel = (at: string) => {
    const day = formatDate(new Date(at));
    return day === today ? t('today') : day === yesterday ? t('yesterday') : day;
  };
  const groupName = (group: string | null) => (group ? t(`group-${group}` as never) : '');

  async function open(item: InfoBoardItem) {
    setProblem(false);
    if (!viewing && !isRead(item)) {
      try {
        await api(`/notifications/${item.id}/read`, { body: {} });
        setRead((before) => new Set(before).add(item.id));
      } catch {
        setProblem(true);
        return;
      }
    }
    if (item.href) router.push(item.href);
    else router.refresh();
  }

  async function markAll() {
    // NT-12: the newest message this screen has, by its id (ids follow the order messages are written in).
    const newest = [...board.pinned, ...more.rows]
      .map((item) => item.id)
      .sort()
      .at(-1);
    if (!newest) return;
    setBusy(true);
    setProblem(false);
    try {
      await api('/notifications/read-all', { body: { upTo: newest } });
      router.refresh();
    } catch {
      setProblem(true);
    } finally {
      setBusy(false);
    }
  }

  const row = (item: InfoBoardItem) => {
    const Icon = item.mandatory ? TriangleAlert : (ICONS[item.group ?? ''] ?? Inbox);
    const unread = !isRead(item);
    return (
      <li key={item.id}>
        <button
          type="button"
          data-message={item.id}
          onClick={() => void open(item)}
          className={cn(
            'flex w-full items-start gap-3 rounded-lg border bg-surface px-4 py-3 text-start hover:border-border-control',
            item.mandatory && unread ? 'border-status-danger-fg' : 'border-border',
          )}
        >
          <span aria-hidden className={cn('mt-2 size-2 shrink-0 rounded-full', unread ? 'bg-primary' : 'bg-transparent')} />
          <Icon
            aria-hidden
            className={cn('mt-0.5 size-5 shrink-0', item.mandatory && unread ? 'text-status-danger-fg' : 'text-fg-muted')}
          />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-start justify-between gap-2">
              <span className={cn('text-sm', unread ? 'font-semibold' : 'font-medium')}>{item.title}</span>
              {item.mandatory && unread ? (
                <span className="rounded-full bg-status-danger-bg px-2 py-0.5 text-xs text-status-danger-fg">{t('mandatory')}</span>
              ) : null}
            </span>
            {item.line ? <span className="block text-sm text-fg-muted">{item.line}</span> : null}
            <span className="block text-xs text-fg-muted">
              {dayLabel(item.at) === t('today') || dayLabel(item.at) === t('yesterday')
                ? `${dayLabel(item.at)} ${formatTime(new Date(item.at))}`
                : `${formatDate(new Date(item.at))} ${formatTime(new Date(item.at))}`}
              {item.group ? ` · ${groupName(item.group)}` : ''}
              <span className="sr-only">{unread ? `, ${t('unread')}` : ''}</span>
            </span>
          </span>
        </button>
      </li>
    );
  };

  // The rest, by day.
  const days: { label: string; items: InfoBoardItem[] }[] = [];
  for (const item of more.rows) {
    const label = dayLabel(item.at);
    const last = days.at(-1);
    if (last && last.label === label) last.items.push(item);
    else days.push({ label, items: [item] });
  }
  const unread = board.counts.unread - [...more.rows, ...board.pinned].filter((item) => !item.read && read.has(item.id)).length;
  const empty = board.pinned.length === 0 && more.rows.length === 0;

  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle', { unread: Math.max(0, unread), mandatory: board.counts.mandatory })}
        actions={
          !viewing && unread > 0 ? (
            <Button variant="outline" disabled={busy} onClick={() => void markAll()}>
              <CheckCheck aria-hidden />
              {t('mark-all-read')}
            </Button>
          ) : null
        }
      />
      {problem ? <Alert tone="danger" title={t('error')} /> : null}
      {/* "Bundle pending" (frame 66:8557): pushes wait for their slot; the board shows the messages already. */}
      {board.push.waiting > 0 && board.push.at ? (
        <div data-bundle-pending>
          <Alert tone="info" title={board.push.mode === 'BUNDLED' ? t('bundle-title') : t('quiet-title')}>
            {t('bundle-text', { count: board.push.waiting, time: formatTime(new Date(board.push.at)) })}
          </Alert>
        </div>
      ) : null}
      {empty ? <ListEmpty on="page" icon={Inbox} title={t('empty')} text={t('empty-text')} /> : null}
      {board.pinned.length > 0 ? <ul className="flex flex-col gap-2">{board.pinned.map(row)}</ul> : null}
      {days.map((day) => (
        <section key={day.label} className="flex flex-col gap-2">
          <h2 className="text-sm text-fg-muted">{day.label}</h2>
          <ul className="flex flex-col gap-2">{day.items.map(row)}</ul>
        </section>
      ))}
      <More more={more.more} />
    </div>
  );
}
