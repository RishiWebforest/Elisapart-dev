'use client';
// ADM-80 Data import (slice 2g part 3; IM-1 to IM-7, decisions D-8, D-9). New import: what (central list
// values, which list), the source note, the CSV file (a template to download). "Check" uploads it: a file
// that cannot be read, lacks the columns or is too large is refused as a whole; otherwise every row is
// checked in the background. Then the result: rows with errors and "Import valid rows only" / "Upload a new
// file", or the preview and "Import" / "Cancel". Imported: the counts. Earlier imports with their rows.
import type { ImportJobView, ImportRowView } from '@elisapart/core';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState, type FormEvent } from 'react';
import { Badge } from '@/components/admin/badge';
import { selectClass } from '@/components/admin/form';
import { HotelSettingsTabs } from '@/components/admin/hotel-settings-tabs';
import { ListEmpty } from '@/components/admin/list-empty';
import { PageHeader } from '@/components/admin/page-header';
import { Pagination } from '@/components/admin/pagination';
import { Panel } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { api, ApiError } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { newId } from '@/lib/ids';
import { textIn } from '@/lib/text-in';

type List = { key: string; label: { de: string; en: string } };
type Detail = { job: ImportJobView; rows: ImportRowView[]; pagination: { page: number; limit: number; total: number } };

const WORKING = ['UPLOADED', 'VALIDATING', 'IMPORTING'];

export function ImportPage({
  imports,
  lists,
  tabs,
  viewing,
}: {
  imports: { items: ImportJobView[]; pagination: { page: number; limit: number; total: number } };
  lists: List[];
  tabs: { masterData: boolean; templates: boolean };
  viewing: boolean;
}) {
  const t = useTranslations('imports');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const router = useRouter();
  const [listKey, setListKey] = useState(lists[0]?.key ?? '');
  const [sourceNote, setSourceNote] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [log, setLog] = useState<Detail | null>(null);

  const listName = (key: string | undefined) => {
    const list = lists.find((entry) => entry.key === key);
    return list ? textIn(list.label, locale) : (key ?? '');
  };
  /** A text whose key is made at run time (a problem code, a file reason), with its values. */
  const say = (key: string, values: Record<string, string>) =>
    (t as unknown as (key: string, values: Record<string, string>) => string)(key, values);
  // Text keys are group.slug: codes and columns with "_" become "-" (too_long → too-long).
  const slug = (value: string) => value.toLowerCase().replace(/_/g, '-');
  const problemText = (entry: { field: string; code: string }) => {
    const field = t.has(`column-${slug(entry.field)}` as never) ? t(`column-${slug(entry.field)}` as never) : entry.field;
    return t.has(`problem-${slug(entry.code)}` as never) ? say(`problem-${slug(entry.code)}`, { field }) : entry.code;
  };

  // While the file is checked or written, its state is asked for every two seconds.
  const working = detail && WORKING.includes(detail.job.state) ? detail.job.id : null;
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => {
      api<Detail>(`/imports/${working}?limit=200`, { background: true }).then(
        (next) => {
          setDetail(next);
          if (!WORKING.includes(next.job.state)) router.refresh();
        },
        () => undefined,
      );
    }, 2000);
    return () => clearInterval(timer);
  }, [working, router]);

  async function upload(event: FormEvent) {
    event.preventDefault();
    const missing: Record<string, string> = {};
    if (!sourceNote.trim()) missing.sourceNote = t('required');
    if (!file) missing.file = t('required');
    setFields(missing);
    if (!file || Object.keys(missing).length > 0) return;
    setBusy(true);
    setProblem(null);
    const id = newId();
    const query = new URLSearchParams({ type: 'list-values', listKey, sourceNote: sourceNote.trim(), fileName: file.name });
    try {
      const response = await fetch(`/api/v1/imports/${id}?${query.toString()}`, {
        method: 'PUT',
        headers: { 'content-type': 'text/csv' },
        body: file,
      });
      const payload = (await response.json().catch(() => null)) as {
        data?: ImportJobView;
        error?: { code: string; details?: { code: string; message: string }[] };
      } | null;
      if (!response.ok || !payload?.data) {
        const failure = payload?.error;
        if (failure?.code === 'IMPORT_FILE_INVALID') {
          const reason = failure.details?.[0];
          setProblem(say(`file-${slug(reason?.code ?? 'unreadable')}`, { detail: reason?.message ?? '' }));
        } else if (failure?.code === 'PERMISSION_DENIED') setProblem(t('error-permission'));
        else setProblem(t('error'));
        return;
      }
      setDetail({ job: payload.data, rows: [], pagination: { page: 1, limit: 200, total: 0 } });
    } catch {
      setProblem(t('error'));
    } finally {
      setBusy(false);
    }
  }

  async function act(path: 'execute' | 'cancel') {
    if (!detail) return;
    setBusy(true);
    setProblem(null);
    try {
      const job = await api<ImportJobView>(`/imports/${detail.job.id}/${path}`, { method: 'POST', body: { version: detail.job.version } });
      if (path === 'cancel') {
        setDetail(null);
        setFile(null);
      } else setDetail({ ...detail, job });
      router.refresh();
    } catch (error) {
      setProblem(error instanceof ApiError && error.code === 'VERSION_CONFLICT' ? t('error-conflict') : t('error'));
    } finally {
      setBusy(false);
    }
  }

  async function openLog(job: ImportJobView) {
    setLog(await api<Detail>(`/imports/${job.id}?limit=200`).catch(() => null));
  }

  const rowsTable = (rows: ImportRowView[]) => (
    // U-3 exception: the rows of one file, at most 200 shown, scrolled sideways on the phone.
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-fg-muted">
            <th className="px-3 py-2 text-start font-medium">{t('row')}</th>
            <th className="px-3 py-2 text-start font-medium">{t('column-label')}</th>
            <th className="px-3 py-2 text-start font-medium">{t('column-label-en')}</th>
            <th className="px-3 py-2 text-start font-medium">{t('status')}</th>
            <th className="px-3 py-2 text-start font-medium">{t('message')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.rowNo} data-row={row.rowNo} className="border-t border-border">
              <td className="px-3 py-2">{row.rowNo}</td>
              <td className="px-3 py-2">{row.raw.label || '–'}</td>
              <td className="px-3 py-2">{row.raw.label_en || '–'}</td>
              <td className="px-3 py-2">
                <Badge
                  tone={
                    row.state === 'ERROR' ? 'danger' : row.state === 'IMPORTED' ? 'success' : row.state === 'VALID' ? 'info' : 'neutral'
                  }
                >
                  {t(`row-${row.state.toLowerCase()}` as never)}
                </Badge>
              </td>
              <td className="px-3 py-2">{row.problems.map(problemText).join('; ') || '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  const job = detail?.job;
  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <HotelSettingsTabs current="/admin/import" masterData={tabs.masterData} templates={tabs.templates} imports />
      <p className="max-w-3xl text-sm text-fg-muted">{t('hint')}</p>
      {problem ? <Alert tone="danger" title={problem} /> : null}

      {job && WORKING.includes(job.state) ? (
        <Alert tone="info" title={job.state === 'IMPORTING' ? t('importing') : t('checking')}>
          {t('working-text', { name: job.fileName })}
        </Alert>
      ) : null}
      {job?.state === 'VALIDATED' && detail ? (
        <div className="flex flex-col gap-3" data-import="checked">
          {job.counts.errors > 0 ? (
            <Alert tone="danger" title={t('errors-title', { errors: job.counts.errors, rows: job.counts.rows })}>
              {t('errors-text')}
            </Alert>
          ) : (
            <Alert tone="info" title={t('preview-title', { count: job.counts.valid })}>
              {t('preview-text')}
            </Alert>
          )}
          <p className="text-sm text-fg-muted">
            {job.fileName} · {listName(job.options.listKey)} · {job.sourceNote}
          </p>
          <Panel title={t('result')}>{rowsTable(detail.rows)}</Panel>
          {viewing ? null : (
            <div className="flex flex-wrap gap-2">
              {job.counts.valid > 0 ? (
                <Button onClick={() => void act('execute')} disabled={busy}>
                  {job.counts.errors > 0 ? t('import-valid-only') : t('import')}
                </Button>
              ) : null}
              <Button variant="outline" onClick={() => void act('cancel')} disabled={busy}>
                {job.counts.errors > 0 ? t('new-file') : tCommon('cancel')}
              </Button>
            </div>
          )}
        </div>
      ) : null}
      {job?.state === 'IMPORTED' ? (
        <Alert tone="success" title={t('imported-title')}>
          <span data-import="imported">
            {t('imported-text', { imported: job.counts.imported, skipped: job.counts.skipped, list: listName(job.options.listKey) })}
          </span>
        </Alert>
      ) : null}
      {job?.state === 'FAILED' ? <Alert tone="danger" title={t('failed')} /> : null}

      {viewing || (job && job.state !== 'IMPORTED' && job.state !== 'FAILED') ? null : (
        <Panel title={t('new-import')}>
          <form className="flex flex-col gap-4" onSubmit={(event) => void upload(event)} noValidate>
            <Field label={`${t('what')} *`} htmlFor="import-list">
              <select id="import-list" className={selectClass} value={listKey} onChange={(e) => setListKey(e.target.value)}>
                {lists.map((list) => (
                  <option key={list.key} value={list.key}>
                    {t('list-values-of', { list: textIn(list.label, locale) })}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={`${t('source')} *`} htmlFor="import-source" error={fields.sourceNote} hint={t('source-hint')}>
              <Input id="import-source" value={sourceNote} maxLength={300} onChange={(e) => setSourceNote(e.target.value)} />
            </Field>
            <Field label={`${t('file')} *`} htmlFor="import-file" error={fields.file} hint={t('file-hint')}>
              <input
                id="import-file"
                type="file"
                accept=".csv,text/csv"
                className="text-sm file:me-3 file:rounded-sm file:border file:border-border-control file:bg-surface file:px-3 file:py-2"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={busy}>
                {t('check')}
              </Button>
              <a
                className="inline-flex h-11 items-center px-3 text-sm font-medium text-fg-brand underline"
                href="/api/v1/imports/templates/list-values"
                download
              >
                {t('template')}
              </a>
            </div>
          </form>
        </Panel>
      )}

      <Panel title={t('earlier')}>
        {imports.items.length === 0 ? <ListEmpty title={t('none')} /> : null}
        <ul className="flex flex-col gap-2 empty:hidden">
          {imports.items.map((entry) => (
            <li
              key={entry.id}
              data-import-row={entry.state}
              className="flex flex-wrap items-start gap-3 rounded-md border border-border px-4 py-3 text-sm"
            >
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {t('list-values-of', { list: listName(entry.options.listKey) })} · {formatDate(new Date(entry.createdAt))} ·{' '}
                  {entry.createdBy}
                </p>
                <p className="text-xs text-fg-muted">
                  {t('counts', { rows: entry.counts.rows, imported: entry.counts.imported, skipped: entry.counts.skipped })} ·{' '}
                  {entry.sourceNote}
                </p>
              </div>
              <Badge tone={entry.state === 'IMPORTED' ? 'success' : entry.state === 'FAILED' ? 'danger' : 'neutral'}>
                {t(`state-${entry.state.toLowerCase()}` as never)}
              </Badge>
              {entry.rowsRemoved ? null : (
                <Button size="small" variant="ghost" onClick={() => void openLog(entry)}>
                  {t('log')}
                </Button>
              )}
            </li>
          ))}
        </ul>
        <Pagination
          page={imports.pagination.page}
          limit={imports.pagination.limit}
          total={imports.pagination.total}
          hrefFor={(page, limit) => `/admin/import?page=${page}&limit=${limit}`}
        />
      </Panel>

      <Sheet
        open={log !== null}
        onClose={() => setLog(null)}
        title={t('log')}
        subtitle={log ? `${log.job.fileName} · ${log.job.sourceNote}` : undefined}
        closeLabel={tCommon('close')}
        onSubmit={(event) => {
          event.preventDefault();
          setLog(null);
        }}
        footer={
          <div className="flex justify-end">
            <Button type="submit">{tCommon('close')}</Button>
          </div>
        }
      >
        {log ? rowsTable(log.rows) : null}
      </Sheet>
    </div>
  );
}
