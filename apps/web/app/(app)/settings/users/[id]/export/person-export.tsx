'use client';
// SA-24 Data export for a person (slice 2g part 2; DX-1 to DX-6, DP-3, DP-4; decisions D-5 to D-7). The
// person's requests (open, entered by letter, answered), a new export (for the open request or with a
// reason, the parts, Excel or CSV inside the ZIP), its progress with "Cancel", the ready file to download
// (only for who asked), a failed export with "Try again", and every earlier export of the person.
import type { DataRequestView, PersonDataExport, PersonExportPart, PersonExportView } from '@elisapart/core';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState, type FormEvent } from 'react';
import { Badge } from '@/components/admin/badge';
import { checkClass, Choices, noErrors, selectClass, SheetFooter } from '@/components/admin/form';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { openProblemReport } from '@/components/problem-report';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DateField } from '@/components/ui/date-field';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import type { FormErrors } from '@/lib/admin-errors';
import { api, ApiError } from '@/lib/api';
import { formatDate, formatDay, todayInBerlin } from '@/lib/format';
import { newId } from '@/lib/ids';
import { formatSize } from '@/lib/upload';

type OpenSheet = { kind: 'enter' } | { kind: 'answer'; request: DataRequestView } | null;

export function PersonExport({ view, viewing }: { view: PersonDataExport; viewing: boolean }) {
  const t = useTranslations('privacy');
  const tSystem = useTranslations('system');
  const tCommon = useTranslations('common');
  const tNav = useTranslations('nav');
  const locale = useLocale();
  const router = useRouter();
  const open = view.requests.find((request) => request.state === 'OPEN') ?? null;
  const [forRequest, setForRequest] = useState(open !== null);
  const [reason, setReason] = useState('');
  const [parts, setParts] = useState<PersonExportPart[]>([...view.parts]);
  const [format, setFormat] = useState<'XLSX' | 'CSV'>('XLSX');
  const [errors, setErrors] = useState<FormErrors>(noErrors);
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState<OpenSheet>(null);
  const [sheetForm, setSheetForm] = useState({ day: todayInBerlin(), reference: '' });
  const [sheetErrors, setSheetErrors] = useState<FormErrors>(noErrors);
  // The newest export of the person who looks: from the server, with its progress while it runs.
  const latest = view.exports.find((job) => job.mine) ?? null;
  const [live, setLive] = useState<{ id: string; state: PersonExportView['state']; partsDone: number } | null>(null);
  const current = latest && live?.id === latest.id ? { ...latest, state: live.state, partsDone: live.partsDone } : latest;

  const running = current !== null && (current.state === 'QUEUED' || current.state === 'RUNNING');
  const runningId = running ? current.id : null;
  useEffect(() => {
    if (!runningId) return;
    const timer = setInterval(() => {
      api<{ state: PersonExportView['state']; rowsDone: number }>(`/exports/${runningId}`, { background: true }).then(
        (job) => {
          setLive({ id: runningId, state: job.state, partsDone: job.rowsDone });
          // A finished export: the server's list, with its file.
          if (job.state !== 'QUEUED' && job.state !== 'RUNNING') router.refresh();
        },
        () => undefined,
      );
    }, 2000);
    return () => clearInterval(timer);
  }, [runningId, router]);

  const partName = (part: PersonExportPart) => t(`part-${part}`);
  const stateBadge = (state: PersonExportView['state']) =>
    state === 'READY' ? (
      <Badge tone="success">{t('export-state-ready')}</Badge>
    ) : state === 'FAILED' ? (
      <Badge tone="danger">{t('export-state-failed')}</Badge>
    ) : state === 'QUEUED' || state === 'RUNNING' ? (
      <Badge tone="info">{t('export-state-running')}</Badge>
    ) : state === 'CANCELLED' ? (
      <Badge tone="neutral">{t('export-state-cancelled')}</Badge>
    ) : (
      <Badge tone="neutral">{t('export-state-expired')}</Badge>
    );

  async function create(event?: FormEvent, again?: PersonExportView) {
    event?.preventDefault();
    const fields: Record<string, string> = {};
    const body = again
      ? { parts: again.parts, tableFormat: again.tableFormat, reason: again.reason, requestId: again.requestId }
      : { parts, tableFormat: format, reason: forRequest && open ? null : reason.trim(), requestId: forRequest && open ? open.id : null };
    if (body.parts.length === 0) fields.parts = t('required');
    if (!body.requestId && !body.reason) fields.reason = t('required');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    setBusy(true);
    setErrors(noErrors);
    try {
      await api<PersonExportView>(`/admin/users/${view.person.id}/data-exports/${newId()}`, { method: 'PUT', body });
      router.refresh();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'EXPORT_RUNNING') setErrors({ form: t('error-running'), fields: {} });
      else if (error instanceof ApiError && error.code === 'VALIDATION_ERROR') setErrors({ form: t('error-fields'), fields: {} });
      else setErrors({ form: t('error-admin'), fields: {} });
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    if (!current) return;
    await api(`/exports/${current.id}/cancel`, { method: 'POST', body: {} }).catch(() => undefined);
    router.refresh();
  }

  async function submitSheet(event: FormEvent) {
    event.preventDefault();
    if (!sheet) return;
    const fields: Record<string, string> = {};
    if (!sheetForm.day) fields.day = t('required');
    if (sheet.kind === 'enter' && !sheetForm.reference.trim()) fields.reference = t('required');
    if (Object.keys(fields).length > 0) return setSheetErrors({ fields });
    setSheetErrors(noErrors);
    try {
      if (sheet.kind === 'enter')
        await api(`/admin/users/${view.person.id}/data-requests/${newId()}`, {
          method: 'PUT',
          body: { receivedOn: sheetForm.day, reference: sheetForm.reference.trim() },
        });
      else {
        // Review 05, F-32: only an export that can still be downloaded goes with the answer.
        const ready = view.exports.find((job) => job.state === 'READY');
        await api(`/admin/data-requests/${sheet.request.id}/answer`, {
          method: 'POST',
          body: { version: sheet.request.version, handedOverOn: sheetForm.day, exportJobId: ready?.id ?? null },
        });
      }
      setSheet(null);
      router.refresh();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'DUPLICATE') setSheetErrors({ form: t('error-open-person'), fields: {} });
      else if (error instanceof ApiError && error.code === 'VALIDATION_ERROR') setSheetErrors({ form: t('error-day'), fields: {} });
      else if (error instanceof ApiError && error.code === 'VERSION_CONFLICT') setSheetErrors({ form: t('error-conflict'), fields: {} });
      else setSheetErrors({ form: t('error-admin'), fields: {} });
    }
  }

  const share = current && current.parts.length > 0 ? Math.round((current.partsDone / current.parts.length) * 100) : 0;

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <PageHeader
        title={tSystem('data-export-for-a-person')}
        subtitle={`${view.person.displayName} · ${view.person.email}`}
        crumbsLabel={tNav('users-rights')}
        crumbs={[
          { label: tNav('users-rights'), href: '/settings/users' },
          { label: view.person.displayName, href: `/settings/users/${view.person.id}/rights` },
          { label: tSystem('data-export') },
        ]}
      />

      <Panel title={t('requests')}>
        {view.requests.length === 0 ? <p className="text-sm text-fg-muted">{t('no-requests')}</p> : null}
        <ul className="flex flex-col gap-2 empty:hidden">
          {view.requests.map((request) => (
            <li
              key={request.id}
              data-request={request.state}
              className="flex flex-wrap items-start gap-3 rounded-md border border-border px-4 py-3 text-sm"
            >
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {request.source === 'PORTAL' ? t('request-portal') : t('request-entered', { reference: request.reference ?? '' })}
                </p>
                <p className="text-xs text-fg-muted">
                  {t('request-dates', { date: formatDay(request.receivedOn), answerBy: formatDay(request.answerBy) })}
                  {request.answeredOn
                    ? ` · ${t('request-answered', { date: formatDay(request.answeredOn), name: request.answeredBy ?? '' })}`
                    : ''}
                </p>
              </div>
              {request.state === 'OPEN' ? (
                <Badge tone={request.overdue ? 'danger' : 'warning'}>{request.overdue ? t('state-overdue') : t('state-open')}</Badge>
              ) : (
                <Badge tone={request.state === 'ANSWERED' ? 'success' : 'neutral'}>
                  {request.state === 'ANSWERED' ? t('state-answered') : t('state-withdrawn')}
                </Badge>
              )}
              {request.state === 'OPEN' && !viewing ? (
                <Button
                  size="small"
                  variant="outline"
                  onClick={() => {
                    setSheetForm({ day: todayInBerlin(), reference: '' });
                    setSheetErrors(noErrors);
                    setSheet({ kind: 'answer', request });
                  }}
                >
                  {t('mark-answered')}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        {!open && !viewing ? (
          <div>
            <Button
              variant="ghost"
              onClick={() => {
                setSheetForm({ day: todayInBerlin(), reference: '' });
                setSheetErrors(noErrors);
                setSheet({ kind: 'enter' });
              }}
            >
              {t('enter-request')}
            </Button>
          </div>
        ) : null}
      </Panel>

      {current && running ? (
        <div className="flex flex-col gap-2 rounded-md border border-border bg-surface p-4" data-export="running" aria-live="polite">
          <Alert tone="info" title={tSystem('export-is-being-created')}>
            {t('export-running-text')}
          </Alert>
          <div
            className="h-2 overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-valuenow={share}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div className="h-full bg-primary" style={{ width: `${share}%` }} />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-fg-muted">
            <span>{t('export-progress', { done: current.partsDone, total: current.parts.length })}</span>
            <Button size="small" variant="outline" onClick={() => void cancel()}>
              {tSystem('cancel-export')}
            </Button>
          </div>
        </div>
      ) : null}
      {current?.state === 'READY' && current.fileName ? (
        <Alert tone="success" title={tSystem('export-ready')}>
          <span className="flex flex-wrap items-center gap-2" data-export="ready">
            {t('export-ready-text', {
              name: current.fileName,
              size: formatSize(current.sizeBytes ?? 0, locale),
              date: current.expiresAt ? formatDate(new Date(current.expiresAt)) : '',
            })}
            <a className="font-medium text-fg-brand underline" href={`/api/v1/exports/${current.id}/content`} download>
              {t('download')}
            </a>
          </span>
        </Alert>
      ) : null}
      {current?.state === 'FAILED' ? (
        <Alert tone="danger" title={tSystem('export-failed')}>
          <span className="flex flex-col gap-2">
            {t('export-failed-text')}
            {viewing ? null : (
              <span>
                <Button size="small" onClick={() => void create(undefined, current)} disabled={busy}>
                  {t('try-again')}
                </Button>
                <Button size="small" variant="outline" className="ms-2" onClick={() => openProblemReport(null)}>
                  {t('report-problem')}
                </Button>
              </span>
            )}
          </span>
        </Alert>
      ) : null}

      {viewing ? null : (
        <Panel title={tSystem('new-export')}>
          <form className="flex flex-col gap-4" onSubmit={(event) => void create(event)} noValidate>
            {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
            {open ? (
              <Choices legend={`${t('for')} *`}>
                <label className="flex items-center gap-2 text-sm">
                  <input type="radio" name="export-for" className={checkClass} checked={forRequest} onChange={() => setForRequest(true)} />
                  {t('for-request', { date: formatDay(open.receivedOn) })}
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name="export-for"
                    className={checkClass}
                    checked={!forRequest}
                    onChange={() => setForRequest(false)}
                  />
                  {t('for-reason')}
                </label>
              </Choices>
            ) : null}
            {!open || !forRequest ? (
              <Field label={`${t('reason')} *`} htmlFor="export-reason" error={errors.fields.reason} hint={t('reason-hint')}>
                <Input id="export-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
              </Field>
            ) : null}
            <Choices legend={`${t('scope')} *`} error={errors.fields.parts}>
              {view.parts.map((part) => (
                <label key={part} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className={checkClass}
                    checked={parts.includes(part)}
                    onChange={(e) => setParts(e.target.checked ? [...parts, part] : parts.filter((entry) => entry !== part))}
                  />
                  {partName(part)}
                </label>
              ))}
            </Choices>
            <Field label={`${t('format')} *`} htmlFor="export-format">
              <select
                id="export-format"
                className={selectClass}
                value={format}
                onChange={(e) => setFormat(e.target.value as 'XLSX' | 'CSV')}
              >
                <option value="XLSX">{t('format-xlsx')}</option>
                <option value="CSV">{t('format-csv')}</option>
              </select>
            </Field>
            <p className="text-xs text-fg-muted">
              {tSystem('the-export-contains-only-this')} {t('later-parts', { days: view.keepDays })}
            </p>
            <div>
              <Button type="submit" disabled={busy || running}>
                {tSystem('create-export')}
              </Button>
            </div>
          </form>
        </Panel>
      )}

      <Panel title={tSystem('earlier-exports')}>
        {view.exports.length === 0 ? <p className="text-sm text-fg-muted">{tSystem('no-exports-for-this-person')}</p> : null}
        <ul className="flex flex-col gap-2 empty:hidden">
          {view.exports.map((job) => (
            <li
              key={job.id}
              data-export-row={job.state}
              className="flex flex-wrap items-start gap-3 rounded-md border border-border px-4 py-3 text-sm"
            >
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {formatDate(new Date(job.createdAt))} · {job.requestedBy}
                </p>
                <p className="text-xs text-fg-muted">
                  {job.parts.map(partName).join(', ')} · {job.tableFormat === 'XLSX' ? 'Excel' : 'CSV'}
                  {job.reason ? ` · ${job.reason}` : ''}
                </p>
              </div>
              {stateBadge(job.state)}
              {job.mine && job.state === 'READY' ? (
                <a className="text-sm font-medium text-fg-brand underline" href={`/api/v1/exports/${job.id}/content`} download>
                  {t('download')}
                </a>
              ) : null}
            </li>
          ))}
        </ul>
      </Panel>

      <Sheet
        open={sheet !== null}
        onClose={() => setSheet(null)}
        title={sheet?.kind === 'enter' ? t('enter-request') : t('mark-answered')}
        closeLabel={tCommon('close')}
        onSubmit={(event) => void submitSheet(event)}
        footer={<SheetFooter onClose={() => setSheet(null)} busy={false} label={tCommon('save')} />}
      >
        {sheetErrors.form ? <Alert tone="danger" title={sheetErrors.form} /> : null}
        <Field
          label={`${sheet?.kind === 'enter' ? t('received-on') : t('handed-over-on')} *`}
          htmlFor="request-day"
          error={sheetErrors.fields.day}
        >
          <DateField id="request-day" value={sheetForm.day} onChange={(value) => setSheetForm({ ...sheetForm, day: value })} />
        </Field>
        {sheet?.kind === 'enter' ? (
          <Field label={`${t('reference')} *`} htmlFor="request-reference" error={sheetErrors.fields.reference} hint={t('reference-hint')}>
            <Input
              id="request-reference"
              value={sheetForm.reference}
              maxLength={300}
              onChange={(e) => setSheetForm({ ...sheetForm, reference: e.target.value })}
            />
          </Field>
        ) : (
          <p className="text-sm text-fg-muted">{t('answer-note')}</p>
        )}
      </Sheet>
    </div>
  );
}
