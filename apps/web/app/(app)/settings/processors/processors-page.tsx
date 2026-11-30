'use client';
// SA-28 Processor register (slice 2h part 2; PR-1 to PR-6, decisions D-4, D-5). The services with their
// purpose, agreement, privacy information and state; what a service's documentation still misses, named
// per service; one sheet to add and to change a service, with its two documents (kept by the file
// service: versions, virus check, history) and "Retire". A service is documented once both documents and
// the agreement's date are on file; the page works that out, nobody sets it.
import type { FileTile, ProcessorView, RecordFiles } from '@elisapart/core';
import { CircleAlert, CircleCheck, CircleSlash, FileText, History, Plus, ShieldCheck, Upload } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Badge } from '@/components/admin/badge';
import { noErrors, selectClass, textareaClass } from '@/components/admin/form';
import { InterfaceTabs } from '@/components/admin/interface-tabs';
import { ListEmpty } from '@/components/admin/list-empty';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { FileViewer } from '@/components/files/file-viewer';
import { UploadDialog } from '@/components/files/upload-dialog';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DateField } from '@/components/ui/date-field';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { adminErrors, type FormErrors, type Say } from '@/lib/admin-errors';
import { api, ApiError } from '@/lib/api';
import { formatDate, formatDay } from '@/lib/format';
import { newId } from '@/lib/ids';
import { textIn } from '@/lib/text-in';

const KINDS = [
  'hosting',
  'file-storage',
  'backup',
  'email',
  'push',
  'document-recognition',
  'ai',
  'transcription',
  'translation',
  'calendar',
  'pms',
  'error-tracking',
  'other',
] as const;
type Kind = (typeof KINDS)[number];

const empty = {
  name: '',
  kind: 'other' as string,
  provider: '',
  purpose: '',
  dataCategories: '',
  location: '',
  agreementSignedOn: '',
  reviewDueOn: '',
};
type Form = typeof empty;
const formOf = (row: ProcessorView): Form => ({
  name: row.name,
  kind: row.kind,
  provider: row.provider ?? '',
  purpose: row.purpose,
  dataCategories: row.dataCategories,
  location: row.location ?? '',
  agreementSignedOn: row.agreementSignedOn ?? '',
  reviewDueOn: row.reviewDueOn ?? '',
});

/** One of the two documents of a service: what is on file, "Upload" or "Replace" (a new version), and its versions. */
function DocumentRow({
  processorId,
  purpose,
  label,
  onChanged,
}: {
  processorId: string;
  purpose: 'agreement' | 'privacy';
  label: string;
  /** A document was added, replaced or removed: the service's state may have changed. */
  onChanged: () => void;
}) {
  const t = useTranslations('processors');
  const [data, setData] = useState<RecordFiles | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [adding, setAdding] = useState(false);
  const [viewing, setViewing] = useState(false);
  const path = `/records/Processor/${processorId}/files?purpose=${purpose}`;
  const reload = useCallback(async () => {
    setData(await api<RecordFiles>(path, { background: true }));
  }, [path]);
  useEffect(() => {
    let current = true;
    api<RecordFiles>(path, { background: true }).then(
      (next) => {
        if (current) setData(next);
      },
      // The documents are files of Central: without that unit there is nowhere to keep them.
      () => {
        if (current) setUnavailable(true);
      },
    );
    return () => {
      current = false;
    };
  }, [path]);
  const file: FileTile | undefined = data?.files[0];
  // PR-2: a document counts once its virus check is done. While it is being checked the row looks again
  // every few seconds, and tells the sheet when the check has finished.
  const checking = file?.state === 'checking';
  useEffect(() => {
    if (!checking) return;
    const timer = setInterval(() => {
      api<RecordFiles>(path, { background: true }).then(
        (next) => {
          setData(next);
          if (next.files[0]?.state !== 'checking') onChanged();
        },
        () => undefined,
      );
    }, 3000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the sheet's callback is made anew on every render
  }, [checking, path]);
  const changed = () => {
    void reload().catch(() => undefined);
    onChanged();
  };
  return (
    <div className="flex flex-col gap-1.5" data-document={purpose}>
      <p className="text-sm font-medium">{label} *</p>
      <div className="flex flex-wrap items-center gap-3 rounded-md border border-border px-3 py-2">
        <FileText aria-hidden className="size-5 shrink-0 text-fg-muted" />
        <span className="min-w-0 flex-1 text-sm">
          <span className="block truncate">{file ? file.title : t('not-on-file')}</span>
          <span className="block text-xs text-fg-muted">
            {file ? t('version', { no: file.versionNo, date: formatDate(new Date(file.uploadedAt)) }) : t('pdf')}
          </span>
        </span>
        {file ? (
          <Button size="small" variant="ghost" onClick={() => setViewing(true)}>
            <History aria-hidden />
            {t('versions')}
          </Button>
        ) : null}
        {data?.may.add ? (
          <Button size="small" variant="outline" onClick={() => setAdding(true)}>
            <Upload aria-hidden />
            {file ? t('replace') : t('upload')}
          </Button>
        ) : null}
      </div>
      {unavailable ? <p className="text-xs text-status-warning-fg">{t('documents-unavailable')}</p> : null}
      {adding && data ? (
        <UploadDialog
          open
          onClose={() => setAdding(false)}
          onUploaded={changed}
          target={{ recordType: 'Processor', recordId: processorId, purpose }}
          subtitle={label}
          limits={data.limits}
        />
      ) : null}
      {viewing && file && data ? (
        <FileViewer fileId={file.id} linkId={file.linkId} limits={data.limits} onClose={() => setViewing(false)} onChanged={changed} />
      ) : null}
    </div>
  );
}

export function ProcessorsPage({
  processors,
  interfaceNames,
  open,
  viewing,
}: {
  processors: ProcessorView[];
  /** The names of the interfaces the portal knows, by key (a service names the interfaces that use it). */
  interfaceNames: Record<string, { de: string; en: string }>;
  /** A service to open at once (from the Interfaces page). */
  open: string | null;
  viewing: boolean;
}) {
  const t = useTranslations('processors');
  const tNav = useTranslations('nav');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const router = useRouter();
  const say: Say = (key, values) => t(key as never, values as never);
  /** The sheet: closed, adding, or one service. */
  // A service named in the address is open from the start (the page is made anew when the address names another).
  const first = open ? (processors.find((entry) => entry.id === open) ?? null) : null;
  const [sheet, setSheet] = useState<'closed' | 'add' | 'edit'>(first ? 'edit' : 'closed');
  const [current, setCurrent] = useState<ProcessorView | null>(first);
  const [form, setForm] = useState<Form>(first ? formOf(first) : empty);
  const [errors, setErrors] = useState<FormErrors>(noErrors);
  const [busy, setBusy] = useState(false);

  const usedBy = (row: ProcessorView) =>
    row.usedBy.map((key) => (interfaceNames[key] ? textIn(interfaceNames[key], locale) : key)).join(', ');
  const kindName = (kind: string) => ((KINDS as readonly string[]).includes(kind) ? t(`kind-${kind as Kind}`) : kind);
  const openService = (row: ProcessorView) => {
    setErrors(noErrors);
    setBusy(false);
    setCurrent(row);
    setForm(formOf(row));
    setSheet('edit');
  };
  const openAdd = () => {
    setErrors(noErrors);
    setBusy(false);
    setCurrent(null);
    setForm(empty);
    setSheet('add');
  };
  const close = () => setSheet('closed');

  /** After a document changed: the service's state and version, without touching what is typed. */
  const refresh = async () => {
    if (!current) return;
    try {
      setCurrent(await api<ProcessorView>(`/processors/${current.id}`, { background: true }));
      router.refresh();
    } catch {
      // The list still shows the last known state; the next save says so if it is stale.
    }
  };

  const failure = (error: unknown): FormErrors => {
    if (error instanceof ApiError && error.code === 'DUPLICATE') return { fields: { name: t('error-duplicate') } };
    if (error instanceof ApiError && error.code === 'PROCESSOR_IN_USE') return { form: t('error-in-use'), fields: {} };
    return adminErrors(error, say);
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (viewing) return close();
    const fields: Record<string, string> = {};
    if (!form.name.trim()) fields.name = t('required');
    if (!form.purpose.trim()) fields.purpose = t('required');
    if (!form.dataCategories.trim()) fields.dataCategories = t('required');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    setBusy(true);
    setErrors(noErrors);
    const body = {
      name: form.name.trim(),
      kind: form.kind,
      provider: form.provider.trim() || null,
      purpose: form.purpose.trim(),
      dataCategories: form.dataCategories.trim(),
      location: form.location.trim() || null,
      agreementSignedOn: form.agreementSignedOn || null,
      reviewDueOn: form.reviewDueOn || null,
    };
    try {
      if (sheet === 'add') {
        // The new service stays open: its two documents are uploaded next.
        const made = await api<ProcessorView>(`/processors/${newId()}`, { method: 'PUT', body });
        setCurrent(made);
        setForm(formOf(made));
        setSheet('edit');
        setBusy(false);
      } else if (current) {
        await api(`/processors/${current.id}`, { method: 'PATCH', body: { ...body, version: current.version } });
        close();
      }
      router.refresh();
    } catch (error) {
      setErrors(failure(error));
      setBusy(false);
    }
  }

  async function retire(retired: boolean) {
    if (!current) return;
    setBusy(true);
    setErrors(noErrors);
    try {
      await api(`/processors/${current.id}`, { method: 'PATCH', body: { version: current.version, retired } });
      close();
      router.refresh();
    } catch (error) {
      setErrors(failure(error));
      setBusy(false);
    }
  }

  const missingWords = (row: ProcessorView) => {
    const words = row.missing.map((what) =>
      what === 'agreement' ? t('missing-agreement') : what === 'agreementDate' ? t('missing-agreement-date') : t('missing-privacy'),
    );
    const text = words.length > 1 ? `${words.slice(0, -1).join(', ')} ${t('and')} ${words.at(-1)}` : (words[0] ?? '');
    return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
  };
  const undocumented = processors.filter((row) => row.state === 'DOCUMENTATION_MISSING');
  const stateBadge = (row: ProcessorView) =>
    row.state === 'DOCUMENTED' ? (
      <Badge tone="success">{t('state-documented')}</Badge>
    ) : row.state === 'RETIRED' ? (
      <Badge tone="neutral">{t('state-retired')}</Badge>
    ) : (
      <Badge tone="warning">{t('state-missing')}</Badge>
    );
  // PR-2: while a document is being checked for viruses the list looks again every few seconds: the
  // service becomes "documented" by itself once the check is done.
  const checkingAny = processors.some((row) => row.checking.length > 0);
  useEffect(() => {
    if (!checkingAny) return;
    const timer = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(timer);
  }, [checkingAny, router]);
  const meta = (row: ProcessorView) =>
    [
      row.purpose,
      row.agreementSignedOn ? t('meta-agreement', { date: formatDay(row.agreementSignedOn) }) : t('meta-no-agreement'),
      row.documents.privacy ? t('meta-privacy') : row.checking.includes('privacy') ? t('meta-privacy-checking') : t('meta-no-privacy'),
      ...(row.checking.includes('agreement') ? [t('meta-agreement-checking')] : []),
      row.usedBy.length > 0 ? t('meta-used-by', { interfaces: usedBy(row) }) : t('meta-unused'),
    ].join(' · ');
  const readOnly = viewing || current?.state === 'RETIRED';

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <PageHeader
        title={tNav('processors')}
        subtitle={t('subtitle')}
        actions={
          viewing ? null : (
            <Button onClick={openAdd}>
              <Plus aria-hidden />
              {t('add')}
            </Button>
          )
        }
      />
      <InterfaceTabs current="/settings/processors" processors />

      {undocumented.length > 0 ? (
        <Alert tone="warning" title={t('missing-title')}>
          <ul className="flex flex-col gap-1" data-testid="missing-documentation">
            {undocumented.map((row) => (
              <li key={row.id}>{t('missing-text', { name: row.name, what: missingWords(row), count: row.missing.length })}</li>
            ))}
          </ul>
          <p className="mt-2">
            {[
              undocumented.some((row) => !row.core) ? t('missing-note') : null,
              undocumented.some((row) => row.core) ? t('missing-core-note') : null,
            ]
              .filter(Boolean)
              .join(' ')}
          </p>
        </Alert>
      ) : null}

      <Panel title={t('services')}>
        {processors.length === 0 ? <ListEmpty icon={ShieldCheck} title={t('empty')} /> : null}
        <ul className="flex flex-col gap-2 empty:hidden">
          {processors.map((row) => {
            const Icon = row.state === 'DOCUMENTED' ? CircleCheck : row.state === 'RETIRED' ? CircleSlash : CircleAlert;
            return (
              <li
                key={row.id}
                data-processor={row.name}
                className="flex flex-wrap items-start gap-3 rounded-md border border-border px-4 py-3 text-sm"
              >
                <Icon
                  aria-hidden
                  className={
                    row.state === 'DOCUMENTED'
                      ? 'mt-0.5 size-5 shrink-0 text-status-success-fg'
                      : row.state === 'RETIRED'
                        ? 'mt-0.5 size-5 shrink-0 text-fg-muted'
                        : 'mt-0.5 size-5 shrink-0 text-status-warning-fg'
                  }
                />
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    {row.name}
                    {stateBadge(row)}
                    {row.core ? <Badge tone="neutral">{t('core')}</Badge> : null}
                    {row.reviewDue ? <Badge tone="warning">{t('review-due')}</Badge> : null}
                  </p>
                  <p className="text-xs break-words text-fg-muted">
                    {row.provider ? `${row.provider} · ` : ''}
                    {meta(row)}
                  </p>
                </div>
                <Button size="small" variant="ghost" onClick={() => openService(row)}>
                  {t('open')}
                  <span className="sr-only">: {row.name}</span>
                </Button>
              </li>
            );
          })}
        </ul>
        <p className="text-xs text-fg-muted">{t('footnote')}</p>
      </Panel>

      <Sheet
        open={sheet !== 'closed'}
        onClose={close}
        title={sheet === 'add' ? t('add') : (current?.name ?? t('edit-title'))}
        subtitle={sheet === 'edit' && current ? `${kindName(current.kind)}${current.core ? ` · ${t('core')}` : ''}` : undefined}
        closeLabel={tCommon('close')}
        onSubmit={(event) => void submit(event)}
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={close}>
              {readOnly ? tCommon('close') : tCommon('cancel')}
            </Button>
            {readOnly ? null : (
              <Button type="submit" disabled={busy}>
                {sheet === 'add' ? t('add-button') : tCommon('save')}
              </Button>
            )}
          </div>
        }
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        {sheet === 'edit' && current ? (
          <div className="flex flex-wrap items-center gap-2" data-testid="processor-state">
            {stateBadge(current)}
            {current.state === 'DOCUMENTATION_MISSING' ? <span className="text-sm text-fg-muted">{missingWords(current)}</span> : null}
          </div>
        ) : null}
        <Field label={`${t('name')} *`} htmlFor="processor-name" error={errors.fields.name}>
          <Input
            id="processor-name"
            value={form.name}
            maxLength={120}
            disabled={readOnly}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </Field>
        <Field label={`${t('kind')} *`} htmlFor="processor-kind" error={errors.fields.kind}>
          <select
            id="processor-kind"
            className={selectClass}
            value={form.kind}
            // The kind of a core service is fixed: the portal knows it by it.
            disabled={readOnly || Boolean(current?.core)}
            onChange={(e) => setForm({ ...form, kind: e.target.value })}
          >
            {KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {kindName(kind)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('provider')} htmlFor="processor-provider" error={errors.fields.provider} hint={t('provider-hint')}>
          <Input
            id="processor-provider"
            value={form.provider}
            maxLength={160}
            disabled={readOnly}
            onChange={(e) => setForm({ ...form, provider: e.target.value })}
          />
        </Field>
        <Field label={`${t('purpose')} *`} htmlFor="processor-purpose" error={errors.fields.purpose}>
          <textarea
            id="processor-purpose"
            className={textareaClass}
            rows={2}
            value={form.purpose}
            maxLength={500}
            disabled={readOnly}
            onChange={(e) => setForm({ ...form, purpose: e.target.value })}
          />
        </Field>
        <Field label={`${t('data')} *`} htmlFor="processor-data" error={errors.fields.dataCategories}>
          <textarea
            id="processor-data"
            className={textareaClass}
            rows={2}
            value={form.dataCategories}
            maxLength={500}
            disabled={readOnly}
            onChange={(e) => setForm({ ...form, dataCategories: e.target.value })}
          />
        </Field>
        <Field label={t('location')} htmlFor="processor-location" error={errors.fields.location} hint={t('location-hint')}>
          <Input
            id="processor-location"
            value={form.location}
            maxLength={160}
            disabled={readOnly}
            onChange={(e) => setForm({ ...form, location: e.target.value })}
          />
        </Field>
        {sheet === 'edit' && current ? (
          <>
            <DocumentRow processorId={current.id} purpose="agreement" label={t('agreement')} onChanged={() => void refresh()} />
            <Field label={t('agreement-date')} htmlFor="processor-agreement-date" error={errors.fields.agreementSignedOn}>
              <DateField
                id="processor-agreement-date"
                value={form.agreementSignedOn}
                disabled={readOnly}
                onChange={(value) => setForm({ ...form, agreementSignedOn: value })}
              />
            </Field>
            <DocumentRow processorId={current.id} purpose="privacy" label={t('privacy')} onChanged={() => void refresh()} />
          </>
        ) : (
          <p className="text-sm text-fg-muted">{t('documents-after-save')}</p>
        )}
        <Field label={t('review-on')} htmlFor="processor-review" error={errors.fields.reviewDueOn} hint={t('review-hint')}>
          <DateField
            id="processor-review"
            value={form.reviewDueOn}
            disabled={readOnly}
            onChange={(value) => setForm({ ...form, reviewDueOn: value })}
          />
        </Field>
        {sheet === 'edit' && current && current.usedBy.length > 0 ? (
          <p className="text-sm text-fg-muted">
            {t('used-by')}: {usedBy(current)}
          </p>
        ) : null}
        {sheet === 'edit' && current && !current.core && !viewing ? (
          <div className="flex flex-col items-start gap-1.5 border-t border-border pt-3">
            <Button variant="outline" disabled={busy} onClick={() => void retire(current.state !== 'RETIRED')}>
              {current.state === 'RETIRED' ? t('bring-back') : t('retire')}
            </Button>
            <p className="text-xs text-fg-muted">{t('retire-note')}</p>
          </div>
        ) : null}
      </Sheet>
    </div>
  );
}
