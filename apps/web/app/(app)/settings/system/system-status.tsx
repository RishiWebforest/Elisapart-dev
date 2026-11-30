'use client';
// SA-16 System status (slice 2h part 1; ER-6 to ER-9, PB-1 to PB-4, decisions D-6, D-7). Tiles; the errors
// of the portal grouped (open or completed), each with a drawer: first and last time, how often, people
// affected, error code, the reference of the latest occurrence, the place in the code, and "Mark as
// completed"; the problem reports people sent, by state, with their text, screenshot, the error they
// belong to, a reply (it goes to the reporter's Info Board) and "forwarded to support"; what the portal
// knows about itself: environment, release, the worker, the jobs. The backups and restore tests are in
// `backups-panel.tsx` (part 3).
import type { ErrorGroupDetail, ErrorGroupView, ProblemReportDetail, ProblemReportRow, SystemStatus } from '@elisapart/core';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState, type FormEvent } from 'react';
import { AuditTabs } from '@/components/admin/audit-tabs';
import { Badge } from '@/components/admin/badge';
import { textareaClass } from '@/components/admin/form';
import { ListEmpty } from '@/components/admin/list-empty';
import { PageHeader } from '@/components/admin/page-header';
import { Pagination } from '@/components/admin/pagination';
import { Panel } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { Alert } from '@/components/ui/alert';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { api, ApiError } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { newId } from '@/lib/ids';
import { BackupBanners, BackupsPanel, backupTiles, RestoreTestSheet } from './backups-panel';

type Paged<T> = { items: T[]; pagination: { page: number; limit: number; total: number } };
type Query = { errors: 'OPEN' | 'COMPLETED'; reports: 'OPEN' | 'IN_PROGRESS' | 'COMPLETED' | null };

const chip =
  'rounded-full border border-border-control px-3 py-1 text-sm aria-[current=page]:border-secondary aria-[current=page]:bg-secondary aria-[current=page]:text-fg-on-brand';

export function SystemStatusPage({
  status,
  errors,
  reports,
  query,
  open,
  tabs,
  viewing,
}: {
  status: SystemStatus;
  errors: Paged<ErrorGroupView>;
  reports: Paged<ProblemReportRow>;
  query: Query;
  /** A group or report to open at once (from an Info Board message). */
  open: { error: string | null; report: string | null };
  tabs: { audit: boolean; viewAs: boolean };
  viewing: boolean;
}) {
  const t = useTranslations('status');
  const tNav = useTranslations('nav');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const router = useRouter();
  const [group, setGroup] = useState<ErrorGroupDetail | null>(null);
  const [report, setReport] = useState<ProblemReportDetail | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [reply, setReply] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState<string | null>(null);
  // The sheet is made anew each time it opens, so it starts with today and the newest backup.
  const [recording, setRecording] = useState(0);
  const [recordOpen, setRecordOpen] = useState(false);
  const record = () => {
    setRecording((count) => count + 1);
    setRecordOpen(true);
  };

  const openGroup = (id: string) =>
    api<ErrorGroupDetail>(`/system/errors/${id}`).then(
      (detail) => {
        setProblem(null);
        setGroup(detail);
      },
      () => setProblem(t('error')),
    );
  const openReport = (id: string) =>
    api<ProblemReportDetail>(`/problem-reports/${id}`).then(
      (detail) => {
        setProblem(null);
        setReply('');
        setNote(detail.forwardedNote ?? '');
        setReport(detail);
      },
      () => setProblem(t('error')),
    );
  // An Info Board message names the group or report to open.
  useEffect(() => {
    if (open.error) void openGroup(open.error);
    else if (open.report) void openReport(open.report);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the address names another record
  }, [open.error, open.report]);

  const href = (change: Partial<{ errors: string; reports: string | null; ep: number; rp: number }>) => {
    const params = new URLSearchParams();
    const errorsState = change.errors ?? (query.errors === 'COMPLETED' ? 'completed' : 'open');
    const reportsState = change.reports === undefined ? (query.reports?.toLowerCase() ?? null) : change.reports;
    if (errorsState === 'completed') params.set('errors', 'completed');
    if (reportsState) params.set('reports', reportsState);
    if (change.ep && change.ep > 1) params.set('ep', String(change.ep));
    if (change.rp && change.rp > 1) params.set('rp', String(change.rp));
    const suffix = params.toString();
    return suffix ? `/settings/system?${suffix}` : '/settings/system';
  };
  const say = (error: unknown) => (error instanceof ApiError && error.code === 'VERSION_CONFLICT' ? t('error-conflict') : t('error'));

  async function setGroupState(state: 'complete' | 'reopen') {
    if (!group) return;
    setBusy(true);
    try {
      await api(`/system/errors/${group.id}/${state}`, { method: 'POST', body: { version: group.version } });
      setGroup(null);
      router.refresh();
    } catch (error) {
      setProblem(say(error));
    } finally {
      setBusy(false);
    }
  }

  async function changeReport(body: { state?: ProblemReportRow['state']; forwardedNote?: string | null }) {
    if (!report) return;
    setBusy(true);
    try {
      setReport(
        await api<ProblemReportDetail>(`/problem-reports/${report.id}`, { method: 'PATCH', body: { version: report.version, ...body } }),
      );
      setProblem(null);
      router.refresh();
    } catch (error) {
      setProblem(say(error));
    } finally {
      setBusy(false);
    }
  }

  async function sendReply(event: FormEvent) {
    event.preventDefault();
    if (!report) return;
    if (!reply.trim()) return setProblem(t('reply-required'));
    setBusy(true);
    try {
      setReport(
        await api<ProblemReportDetail>(`/problem-reports/${report.id}/replies`, {
          method: 'POST',
          body: { id: newId(), text: reply.trim() },
        }),
      );
      setReply('');
      setProblem(null);
      router.refresh();
    } catch (error) {
      setProblem(say(error));
    } finally {
      setBusy(false);
    }
  }

  /** ER-2: proves that a failure is kept: the answer names its reference. */
  async function testError() {
    setTesting(null);
    try {
      await api('/system/test-error', { method: 'POST', body: {} });
    } catch (error) {
      setTesting(error instanceof ApiError && error.reference ? t('test-kept', { reference: error.reference }) : t('error'));
      router.refresh();
    }
  }

  const reportState = (state: ProblemReportRow['state']) =>
    state === 'OPEN' ? (
      <Badge tone="warning">{t('report-open')}</Badge>
    ) : state === 'IN_PROGRESS' ? (
      <Badge tone="info">{t('report-in-progress')}</Badge>
    ) : (
      <Badge tone="success">{t('report-completed')}</Badge>
    );
  const sourceName = (source: ErrorGroupView['source']) =>
    source === 'API' ? t('source-api') : source === 'PAGE' ? t('source-page') : t('source-job');
  const failing = status.jobs.filter((job) => job.failures24h > 0).length;
  const shownJobs = status.jobs.filter((job) => job.scheduled || job.failures24h > 0 || job.lastRunAt);

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <PageHeader
        title={tNav('system-status')}
        subtitle={t('subtitle', { environment: status.environment.name, time: formatDateTime(new Date(status.environment.checkedAt)) })}
      />
      <AuditTabs current="/settings/system" audit={tabs.audit} viewAs={tabs.viewAs} status />
      {problem && !group && !report ? <Alert tone="danger" title={problem} /> : null}
      <BackupBanners backups={status.backups} viewing={viewing} onRecord={record} />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="status-tiles">
        {[
          { label: t('tile-errors'), value: String(status.openErrorGroups24h), tone: status.openErrorGroups24h > 0 },
          ...backupTiles(status.backups, t),
          { label: t('tile-reports'), value: String(status.openProblemReports), tone: false },
          { label: t('tile-jobs'), value: String(failing), tone: failing > 0 },
          {
            label: t('tile-worker'),
            value: status.environment.workerLastSeenAt ? formatDateTime(new Date(status.environment.workerLastSeenAt)) : t('never'),
            tone: !status.environment.workerLastSeenAt,
          },
        ].map((tile) => (
          <div key={tile.label} className="rounded-lg border border-border bg-surface p-4">
            <p className="text-xs text-fg-muted">{tile.label}</p>
            <p className={tile.tone ? 'mt-1 text-xl font-medium text-status-warning-fg' : 'mt-1 text-xl font-medium'}>{tile.value}</p>
          </div>
        ))}
      </div>

      <Panel title={t('errors-grouped')}>
        <div role="group" aria-label={t('state')} className="flex flex-wrap gap-2">
          <Link href={href({ errors: 'open' })} aria-current={query.errors === 'OPEN' ? 'page' : undefined} className={chip}>
            {t('errors-open')}
          </Link>
          <Link href={href({ errors: 'completed' })} aria-current={query.errors === 'COMPLETED' ? 'page' : undefined} className={chip}>
            {t('errors-completed')}
          </Link>
        </div>
        {errors.items.length === 0 ? <ListEmpty title={query.errors === 'OPEN' ? t('no-errors') : t('no-completed-errors')} /> : null}
        <ul className="flex flex-col gap-2 empty:hidden">
          {errors.items.map((row) => (
            <li
              key={row.id}
              data-error-group={row.id}
              className="flex flex-wrap items-start gap-3 rounded-md border border-border px-4 py-3 text-sm"
            >
              <div className="min-w-0 flex-1">
                <p className="font-medium break-words">{row.title}</p>
                <p className="text-xs text-fg-muted">
                  {t('occurrences', { count: row.occurrences, date: formatDateTime(new Date(row.firstSeenAt)) })} · {row.module} ·{' '}
                  {sourceName(row.source)}
                </p>
              </div>
              <Button size="small" variant="ghost" onClick={() => void openGroup(row.id)}>
                {t('details')}
                <span className="sr-only">: {row.title}</span>
              </Button>
            </li>
          ))}
        </ul>
        <Pagination
          page={errors.pagination.page}
          limit={errors.pagination.limit}
          total={errors.pagination.total}
          hrefFor={(page) => href({ ep: page })}
        />
        <p className="text-xs text-fg-muted">{t('errors-note')}</p>
      </Panel>

      <Panel title={t('problem-reports')}>
        <div role="group" aria-label={t('state')} className="flex flex-wrap gap-2">
          {([null, 'open', 'in_progress', 'completed'] as const).map((value) => (
            <Link
              key={value ?? 'all'}
              href={href({ reports: value })}
              aria-current={(query.reports?.toLowerCase() ?? null) === value ? 'page' : undefined}
              className={chip}
            >
              {value === null
                ? t('reports-all')
                : value === 'open'
                  ? t('report-open')
                  : value === 'in_progress'
                    ? t('report-in-progress')
                    : t('report-completed')}
            </Link>
          ))}
        </div>
        {reports.items.length === 0 ? <ListEmpty title={t('no-reports')} /> : null}
        <ul className="flex flex-col gap-2 empty:hidden">
          {reports.items.map((row) => (
            <li
              key={row.id}
              data-report={row.reference}
              className="flex flex-wrap items-start gap-3 rounded-md border border-border px-4 py-3 text-sm"
            >
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {row.reference} · {row.area}
                </p>
                <p className="text-xs text-fg-muted">
                  {row.reporter}
                  {row.unit ? ` · ${row.unit}` : ''} · {formatDateTime(new Date(row.createdAt))}
                  {row.replies > 0 ? ` · ${t('replies', { count: row.replies })}` : ''}
                  {row.forwarded ? ` · ${t('forwarded')}` : ''}
                </p>
              </div>
              {reportState(row.state)}
              <Button size="small" variant="ghost" onClick={() => void openReport(row.id)}>
                {t('open')}
                <span className="sr-only">: {row.reference}</span>
              </Button>
            </li>
          ))}
        </ul>
        <Pagination
          page={reports.pagination.page}
          limit={reports.pagination.limit}
          total={reports.pagination.total}
          hrefFor={(page) => href({ rp: page })}
        />
      </Panel>

      <BackupsPanel backups={status.backups} viewing={viewing} onRecord={record} />

      <Panel title={t('environment')}>
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[12rem_1fr]">
          <dt className="text-fg-muted">{t('environment-name')}</dt>
          <dd>{status.environment.name}</dd>
          <dt className="text-fg-muted">{t('release')}</dt>
          <dd>{status.environment.release}</dd>
          <dt className="text-fg-muted">{t('worker')}</dt>
          <dd>
            {status.environment.workerLastSeenAt
              ? t('worker-seen', { time: formatDateTime(new Date(status.environment.workerLastSeenAt)) })
              : t('worker-never')}
          </dd>
          <dt className="text-fg-muted">{t('separation')}</dt>
          <dd>{t('separation-text')}</dd>
        </dl>
        {viewing ? null : (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="small" variant="outline" onClick={() => void testError()}>
              {t('test-error')}
            </Button>
            <Link href="/settings/system/test-error" className={buttonVariants({ variant: 'ghost', size: 'small' })}>
              {t('test-page')}
            </Link>
            {testing ? (
              <span className="text-sm" data-testid="test-result">
                {testing}
              </span>
            ) : null}
          </div>
        )}
      </Panel>

      <Panel title={t('jobs')}>
        {/* U-3 exception: the fixed list of background jobs, never longer than the screen. */}
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-fg-muted">
                <th className="px-3 py-2 text-start font-medium">{t('job')}</th>
                <th className="px-3 py-2 text-start font-medium">{t('job-last-run')}</th>
                <th className="px-3 py-2 text-start font-medium">{t('job-result')}</th>
                <th className="px-3 py-2 text-start font-medium">{t('job-failures')}</th>
              </tr>
            </thead>
            <tbody>
              {shownJobs.map((job) => (
                <tr key={job.queue} className="border-t border-border">
                  <td className="px-3 py-2 font-mono text-xs">{job.queue}</td>
                  <td className="px-3 py-2">{job.lastRunAt ? formatDateTime(new Date(job.lastRunAt)) : t('never')}</td>
                  <td className="px-3 py-2">
                    {job.lastStatus === 'FAILED' ? (
                      <Badge tone="danger">{t('job-failed')}</Badge>
                    ) : job.lastStatus ? (
                      <Badge tone="success">{t('job-ok')}</Badge>
                    ) : (
                      '–'
                    )}
                  </td>
                  <td className="px-3 py-2">{new Intl.NumberFormat(locale).format(job.failures24h)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-fg-muted">{t('jobs-note')}</p>
      </Panel>

      <Sheet
        open={group !== null}
        onClose={() => setGroup(null)}
        title={group?.title ?? ''}
        subtitle={
          group
            ? `${group.module} · ${t('occurrences', { count: group.occurrences, date: formatDateTime(new Date(group.firstSeenAt)) })}`
            : undefined
        }
        closeLabel={tCommon('close')}
        onSubmit={(event) => {
          event.preventDefault();
          void setGroupState(group?.state === 'OPEN' ? 'complete' : 'reopen');
        }}
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setGroup(null)}>
              {tCommon('close')}
            </Button>
            {viewing ? null : (
              <Button type="submit" disabled={busy}>
                {group?.state === 'OPEN' ? t('mark-completed') : t('reopen')}
              </Button>
            )}
          </div>
        }
      >
        {problem ? <Alert tone="danger" title={problem} /> : null}
        {group ? (
          <>
            <dl className="grid grid-cols-[9rem_1fr] gap-y-2 text-sm">
              <dt className="text-fg-muted">{t('first-seen')}</dt>
              <dd>{formatDateTime(new Date(group.firstSeenAt))}</dd>
              <dt className="text-fg-muted">{t('last-seen')}</dt>
              <dd>{formatDateTime(new Date(group.lastSeenAt))}</dd>
              <dt className="text-fg-muted">{t('affected')}</dt>
              <dd>{t('affected-people', { count: group.affected })}</dd>
              <dt className="text-fg-muted">{t('where')}</dt>
              <dd className="break-all">
                {sourceName(group.source)}
                {group.route ? ` · ${group.route}` : ''}
              </dd>
              {group.errorCode ? (
                <>
                  <dt className="text-fg-muted">{t('error-code')}</dt>
                  <dd>{group.errorCode}</dd>
                </>
              ) : null}
              <dt className="text-fg-muted">{t('last-reference')}</dt>
              <dd className="font-medium" data-testid="group-reference">
                {group.lastReference ?? '–'}
              </dd>
              <dt className="text-fg-muted">{t('release')}</dt>
              <dd>{group.lastRelease ?? '–'}</dd>
              {group.completedAt ? (
                <>
                  <dt className="text-fg-muted">{t('completed')}</dt>
                  <dd>
                    {formatDateTime(new Date(group.completedAt))}
                    {group.completedBy ? ` · ${group.completedBy}` : ''}
                  </dd>
                </>
              ) : null}
            </dl>
            <div>
              <p className="text-sm font-medium">{t('latest')}</p>
              {group.events.length === 0 ? <p className="text-sm text-fg-muted">{t('no-occurrences')}</p> : null}
              <ul className="mt-2 flex flex-col gap-2">
                {group.events.map((event) => (
                  <li key={event.reference} className="rounded-md border border-border px-3 py-2 text-xs">
                    <p className="font-medium">
                      {event.reference} · {formatDateTime(new Date(event.occurredAt))}
                      {event.person ? ` · ${event.person}` : ''}
                      {event.unit ? ` · ${event.unit}` : ''}
                    </p>
                    {event.frames.length > 0 ? <p className="mt-1 font-mono break-all text-fg-muted">{event.frames.join(' ← ')}</p> : null}
                  </li>
                ))}
              </ul>
            </div>
            {group.reports.length > 0 ? (
              <div>
                <p className="text-sm font-medium">{t('reports-about')}</p>
                <ul className="mt-2 flex flex-col gap-1 text-sm">
                  {group.reports.map((entry) => (
                    <li key={entry.id}>
                      <button
                        type="button"
                        className="text-fg-brand underline"
                        onClick={() => {
                          setGroup(null);
                          void openReport(entry.id);
                        }}
                      >
                        {entry.reference}
                      </button>{' '}
                      · {formatDateTime(new Date(entry.createdAt))}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <p className="text-xs text-fg-muted">{t('group-note')}</p>
          </>
        ) : null}
      </Sheet>

      <Sheet
        open={report !== null}
        onClose={() => setReport(null)}
        title={report ? `${report.reference} · ${report.area}` : ''}
        subtitle={report ? `${report.reporter} · ${formatDateTime(new Date(report.createdAt))}` : undefined}
        closeLabel={tCommon('close')}
        onSubmit={(event) => void sendReply(event)}
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setReport(null)}>
              {tCommon('close')}
            </Button>
            {viewing ? null : (
              <Button type="submit" disabled={busy}>
                {t('send-reply')}
              </Button>
            )}
          </div>
        }
      >
        {problem ? <Alert tone="danger" title={problem} /> : null}
        {report ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              {reportState(report.state)}
              {viewing ? null : (
                <>
                  {report.state !== 'IN_PROGRESS' ? (
                    <Button
                      type="button"
                      size="small"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void changeReport({ state: 'IN_PROGRESS' })}
                    >
                      {t('set-in-progress')}
                    </Button>
                  ) : null}
                  {report.state !== 'COMPLETED' ? (
                    <Button
                      type="button"
                      size="small"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void changeReport({ state: 'COMPLETED' })}
                    >
                      {t('set-completed')}
                    </Button>
                  ) : (
                    <Button type="button" size="small" variant="ghost" disabled={busy} onClick={() => void changeReport({ state: 'OPEN' })}>
                      {t('set-open')}
                    </Button>
                  )}
                </>
              )}
            </div>
            <dl className="grid grid-cols-[9rem_1fr] gap-y-2 text-sm">
              <dt className="text-fg-muted">{t('page')}</dt>
              <dd className="break-all">{report.page}</dd>
              <dt className="text-fg-muted">{t('time-on-device')}</dt>
              <dd>{formatDateTime(new Date(report.occurredAt))}</dd>
              <dt className="text-fg-muted">{t('error-reference')}</dt>
              <dd>
                {report.errorGroupId ? (
                  <button
                    type="button"
                    className="text-fg-brand underline"
                    onClick={() => {
                      const id = report.errorGroupId as string;
                      setReport(null);
                      void openGroup(id);
                    }}
                  >
                    {report.errorReference}
                  </button>
                ) : (
                  (report.errorReference ?? t('none'))
                )}
              </dd>
              <dt className="text-fg-muted">{t('device')}</dt>
              <dd className="break-words text-xs text-fg-muted">
                {Object.entries(report.context)
                  .map(([key, value]) => `${key}: ${String(value)}`)
                  .join(' · ') || '–'}
              </dd>
            </dl>
            <p className="rounded-md border border-border bg-muted px-3 py-2 text-sm whitespace-pre-wrap">{report.description}</p>
            {report.screenshot ? (
              <a
                className="text-sm text-fg-brand underline"
                href={`/api/v1/problem-reports/${report.id}/screenshot`}
                target="_blank"
                rel="noreferrer"
              >
                {t('open-screenshot')}
              </a>
            ) : null}
            {report.replyList.length > 0 ? (
              <ul className="flex flex-col gap-2" data-testid="replies">
                {report.replyList.map((entry) => (
                  <li key={entry.id} className="rounded-md border border-border px-3 py-2 text-sm">
                    <p className="text-xs text-fg-muted">
                      {entry.author} · {formatDateTime(new Date(entry.createdAt))}
                    </p>
                    <p className="whitespace-pre-wrap">{entry.text}</p>
                  </li>
                ))}
              </ul>
            ) : null}
            {viewing ? null : (
              <>
                <Field label={t('reply')} htmlFor="report-reply" hint={t('reply-hint')}>
                  <textarea
                    id="report-reply"
                    className={textareaClass}
                    rows={3}
                    maxLength={2000}
                    value={reply}
                    onChange={(e) => setReply(e.target.value)}
                  />
                </Field>
                <Field label={t('forwarded-note')} htmlFor="report-forwarded" hint={t('forwarded-hint')}>
                  <Input id="report-forwarded" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
                </Field>
                <div>
                  <Button
                    type="button"
                    size="small"
                    variant="outline"
                    disabled={busy || note.trim() === (report.forwardedNote ?? '')}
                    onClick={() => void changeReport({ forwardedNote: note.trim() || null })}
                  >
                    {t('save-forwarded')}
                  </Button>
                </div>
              </>
            )}
          </>
        ) : null}
      </Sheet>
      <RestoreTestSheet key={recording} open={recordOpen} onClose={() => setRecordOpen(false)} backups={status.backups} />
    </div>
  );
}
