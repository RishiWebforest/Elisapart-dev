'use client';
// EMP-03 Shift and confirm (build step 5, part 2; R-12; TIME-06, TIME-07): phone first. One of the person's own
// shifts: old and new side by side when it changed, the details, and "Confirm" while the change waits. After the
// deadline the button still works and the change shows as confirmed after the deadline; a change replaced by a
// later publication is not confirmed here (the newer one is). Review 09, F-01 (decision 2): a change of a day on which
// the person no longer works in the hotel needs no confirmation any more; it says so, without the button.
import type { MyShiftView, ShownShift } from '@elisapart/core';
import { AlertTriangle, ArrowRight, CheckCircle2, House, MapPin } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Badge } from '@/components/admin/badge';
import { PageHeader } from '@/components/admin/page-header';
import { SHIFT_COLOUR_HEX } from '@/components/roster/shift-colour';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { api, ApiError } from '@/lib/api';
import { formatDateTime } from '@/lib/format';

const colourOf = (colour: string | null) => SHIFT_COLOUR_HEX[(colour ?? 'grey') as keyof typeof SHIFT_COLOUR_HEX] ?? SHIFT_COLOUR_HEX.grey;

export function ShiftDetail({ view }: { view: MyShiftView }) {
  const t = useTranslations('myroster');
  const locale = useLocale();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const asDate = (day: string) => new Date(`${day}T00:00:00Z`);
  const long = new Intl.DateTimeFormat(locale, { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
  const change = view.change;
  const day = view.current?.shiftDate ?? change?.day ?? view.weekStart;
  const waiting = change && (change.state === 'OPEN' || change.state === 'EXPIRED');

  async function confirm() {
    if (!change) return;
    setBusy(true);
    setProblem(null);
    try {
      await api(`/roster/changes/${change.id}/acknowledge`, { body: {} });
      router.refresh();
    } catch (error) {
      setProblem(
        error instanceof ApiError && error.code === 'INVALID_STATE'
          ? error.details.some((d) => d.code === 'left')
            ? t('no-longer-here')
            : t('replaced')
          : t('confirm-failed'),
      );
    } finally {
      setBusy(false);
    }
  }

  const box = (side: ShownShift | null, label: string) =>
    side ? (
      <div
        className="flex min-w-0 flex-1 flex-col rounded-sm border border-border px-3 py-2"
        style={{ borderInlineStart: `4px solid ${colourOf(side.colour)}` }}
        aria-label={label}
      >
        <span className="text-sm font-medium">{side.shiftModelName ?? t('shift')}</span>
        <span className="tabular-nums">
          {side.startTime}–{side.endTime}
          {side.endsNextDay ? <sup className="ms-0.5">+1</sup> : null}
        </span>
        <span className="text-xs text-fg-muted">{long.format(asDate(side.shiftDate))}</span>
      </div>
    ) : (
      <div
        className="flex min-w-0 flex-1 items-center rounded-sm border border-dashed border-border px-3 py-2 text-sm text-fg-muted"
        aria-label={label}
      >
        {t('no-shift')}
      </div>
    );

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t('shift-title', { day: long.format(asDate(day)) })}
        subtitle={t('shift-subtitle', { week: view.isoWeek, version: view.versionNo, date: formatDateTime(new Date(view.publishedAt)) })}
        crumbs={[{ label: t('back-to-roster'), href: `/roster?week=${view.weekStart}` }]}
      />
      {problem ? <Alert tone="danger" title={problem} /> : null}
      {waiting && change ? (
        <div
          className="flex flex-wrap items-center gap-3 rounded-lg border border-status-warning-fg bg-status-warning-bg px-4 py-3"
          data-confirm-box
        >
          <AlertTriangle className="size-5 shrink-0 text-status-warning-fg" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="font-medium">{t('confirm-shift-change')}</p>
            <p className="text-xs">
              {change.deadlineAt
                ? change.state === 'EXPIRED'
                  ? t('deadline-passed', { date: formatDateTime(new Date(change.deadlineAt)) })
                  : t('deadline', { date: formatDateTime(new Date(change.deadlineAt)) })
                : null}
            </p>
          </div>
          <Button size="small" disabled={busy} onClick={() => void confirm()}>
            {t('confirm')}
          </Button>
        </div>
      ) : null}
      {change && change.state === 'LEFT' ? (
        <p className="text-sm text-fg-muted" data-left>
          {t('no-longer-here')}
        </p>
      ) : null}
      {change && (change.state === 'CONFIRMED' || change.state === 'CONFIRMED_LATE') && change.acknowledgedAt ? (
        <p className="flex items-center gap-2 text-sm" data-confirmed>
          <CheckCircle2 className="size-5 text-status-success-fg" aria-hidden />
          {change.state === 'CONFIRMED_LATE'
            ? t('confirmed-late-on', { date: formatDateTime(new Date(change.acknowledgedAt)) })
            : t('confirmed-on', { date: formatDateTime(new Date(change.acknowledgedAt)) })}
        </p>
      ) : null}
      <div className="flex flex-col gap-4 rounded-lg border border-border bg-surface p-4">
        {change && change.kind !== 'ADDED' ? (
          <div className="flex items-center gap-2">
            {box(change.before, t('before'))}
            <ArrowRight className="size-5 shrink-0 text-fg-muted" aria-hidden />
            {box(change.after, t('after'))}
          </div>
        ) : null}
        <dl className="grid grid-cols-[minmax(6rem,auto)_1fr] gap-x-4 gap-y-3 text-sm">
          <dt className="text-fg-muted">{t('date')}</dt>
          <dd>{long.format(asDate(day))}</dd>
          <dt className="text-fg-muted">{t('shift')}</dt>
          <dd className="flex flex-wrap items-center gap-2">
            {view.current ? (
              <span className="tabular-nums">
                {view.current.shiftModelName ? `${view.current.shiftModelName} ` : ''}
                {view.current.startTime}–{view.current.endTime}
              </span>
            ) : (
              <span>{t('cancelled')}</span>
            )}
            {change && change.kind !== 'ADDED' ? <Badge tone="warning">{t(`kind-${change.kind.toLowerCase()}` as never)}</Badge> : null}
          </dd>
          {view.current ? (
            <>
              <dt className="text-fg-muted">{t('department')}</dt>
              <dd>{view.current.departmentName}</dd>
              <dt className="text-fg-muted">{t('location')}</dt>
              <dd className="flex items-center gap-1">
                {view.current.isHomeOffice ? <House className="size-4" aria-hidden /> : <MapPin className="size-4" aria-hidden />}
                {view.current.isHomeOffice ? t('home-office') : (view.current.locationName ?? view.current.locationText ?? '–')}
              </dd>
              {view.current.internalNote ? (
                <>
                  <dt className="text-fg-muted">{t('note')}</dt>
                  <dd className="whitespace-pre-line">{view.current.internalNote}</dd>
                </>
              ) : null}
            </>
          ) : null}
          <dt className="text-fg-muted">{t('published')}</dt>
          <dd>{t('version-published', { version: view.versionNo, date: formatDateTime(new Date(view.publishedAt)) })}</dd>
        </dl>
      </div>
      <Link href={`/roster?week=${view.weekStart}`} className="text-sm text-fg-brand underline">
        {t('back-to-roster')}
      </Link>
    </div>
  );
}
