'use client';
// The documents of a personnel file (build step 3, part 2): ADM-21 for who manages the file, EMP-21 for
// the person. A document is made with its type and its visibility (PF-1: no default), then its one file is
// uploaded into it; opening one asks the server first, which logs an internal or disciplinary document
// (PF-3), then the file viewer opens. Removing goes through the viewer ("remove from this record"): the
// person's own upload until it is official, otherwise who manages the file (PF-4).
import type { PersonnelDocumentView, PersonnelType, PersonnelVisibility, RecordFiles } from '@elisapart/core';
import { FileText, Lock, Upload } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo, useState, type FormEvent } from 'react';
import { Badge } from '@/components/admin/badge';
import { noErrors, selectClass, SheetFooter } from '@/components/admin/form';
import { ListEmpty } from '@/components/admin/list-empty';
import { Sheet } from '@/components/admin/sheet';
import { FileViewer } from '@/components/files/file-viewer';
import { UploadDialog } from '@/components/files/upload-dialog';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/label';
import type { FormErrors, Say } from '@/lib/admin-errors';
import { api } from '@/lib/api';
import { formatDate, formatDay } from '@/lib/format';
import { hrErrors } from '@/lib/hr-errors';
import { newId } from '@/lib/ids';

type Mode = { kind: 'admin'; employeeId: string } | { kind: 'own' };

interface Props {
  mode: Mode;
  documents: PersonnelDocumentView[];
  types: PersonnelType[];
  /** Admin: may add documents and choose "internal". */
  may: { add: boolean; internal: boolean };
  hiddenInternal?: number;
  /** Reload the list after a change. */
  onChanged: () => void;
}

interface Opened {
  doc: PersonnelDocumentView;
  files: RecordFiles;
}

const place = (id: string) => `/records/PersonnelDocument/${id}/files?purpose=file`;

export function PersonnelDocuments({ mode, documents, types, may, hiddenInternal = 0, onChanged }: Props) {
  const t = useTranslations('personnel');
  const tEmployees = useTranslations('employees');
  const tUsers = useTranslations('users');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const say: Say = (key, values) => tEmployees(key as never, values as never);
  const shared: Say = (key, values) => tUsers(key as never, values as never);
  const admin = mode.kind === 'admin';
  const [typeFilter, setTypeFilter] = useState('');
  const [visibilityFilter, setVisibilityFilter] = useState<'' | PersonnelVisibility>('');
  const [sheet, setSheet] = useState<null | { kind: 'new' } | { kind: 'edit'; doc: PersonnelDocumentView }>(null);
  const [form, setForm] = useState<{ typeId: string; visibility: '' | PersonnelVisibility; official: boolean }>({
    typeId: '',
    visibility: '',
    official: false,
  });
  const [errors, setErrors] = useState<FormErrors>(noErrors);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [upload, setUpload] = useState<null | { id: string; type: PersonnelType; files: RecordFiles }>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [requestId, setRequestId] = useState('');

  const typeName = (type: PersonnelType) => (locale === 'en' && type.labelEn) || type.label;
  const shown = documents.filter(
    (doc) => (!typeFilter || doc.type.id === typeFilter) && (!visibilityFilter || doc.visibility === visibilityFilter),
  );
  // Grouped by type, in the order of the list of types (the categories of the drawing).
  const groups = useMemo(() => {
    const byType = new Map<string, { type: PersonnelType; docs: PersonnelDocumentView[] }>();
    for (const doc of shown) {
      const group = byType.get(doc.type.id) ?? { type: doc.type, docs: [] };
      group.docs.push(doc);
      byType.set(doc.type.id, group);
    }
    return [...byType.values()].sort((a, b) => typeName(a.type).localeCompare(typeName(b.type), locale));
    // typeName depends on the locale only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, locale]);

  function openNew() {
    setForm({ typeId: '', visibility: admin ? '' : 'EMPLOYEE_VISIBLE', official: false });
    setErrors(noErrors);
    setBusy(false);
    setRequestId(newId());
    setSheet({ kind: 'new' });
  }

  function openEdit(doc: PersonnelDocumentView) {
    setForm({ typeId: doc.type.id, visibility: doc.visibility, official: doc.officialAt !== null });
    setErrors(noErrors);
    setBusy(false);
    setSheet({ kind: 'edit', doc });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!sheet) return;
    const fields: Record<string, string> = {};
    if (!form.typeId) fields.documentTypeId = tUsers('required');
    if (!form.visibility) fields.visibility = t('choose-visibility');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    setBusy(true);
    try {
      if (sheet.kind === 'new') {
        const path = admin ? `/admin/employees/${mode.employeeId}/documents/${requestId}` : `/documents/${requestId}`;
        await api(path, {
          method: 'PUT',
          body: admin ? { documentTypeId: form.typeId, visibility: form.visibility } : { documentTypeId: form.typeId },
        });
        const files = await api<RecordFiles>(place(requestId));
        const type = types.find((entry) => entry.id === form.typeId) as PersonnelType;
        setSheet(null);
        setUpload({ id: requestId, type, files });
      } else {
        const doc = sheet.doc;
        await api(`/admin/personnel-documents/${doc.id}`, {
          method: 'PATCH',
          body: {
            version: doc.version,
            ...(form.typeId !== doc.type.id ? { documentTypeId: form.typeId } : {}),
            ...(form.visibility !== doc.visibility ? { visibility: form.visibility } : {}),
            ...(form.official && !doc.officialAt ? { official: true } : {}),
          },
        });
        setSheet(null);
        onChanged();
      }
      setBusy(false);
    } catch (error) {
      setErrors(hrErrors(error, say, shared));
      setBusy(false);
    }
  }

  async function open(doc: PersonnelDocumentView) {
    setProblem(null);
    try {
      // The document first: an internal or disciplinary one is written to the access log (PF-3).
      await api(admin ? `/admin/personnel-documents/${doc.id}` : `/documents/${doc.id}`);
      setOpened({ doc, files: await api<RecordFiles>(place(doc.id)) });
    } catch {
      setProblem(tUsers('error'));
    }
  }

  const badges = (doc: PersonnelDocumentView) => (
    <>
      {admin ? (
        doc.visibility === 'INTERNAL' ? (
          <Badge tone="neutral">
            <Lock className="me-1 size-3" aria-hidden />
            {t('internal')}
          </Badge>
        ) : (
          <Badge tone="info">{t('for-employee')}</Badge>
        )
      ) : null}
      {doc.type.sensitivity === 'DISCIPLINARY' ? <Badge tone="danger">{t('disciplinary')}</Badge> : null}
      {doc.source === 'EMPLOYEE' && !doc.officialAt ? <Badge tone="warning">{t('own-upload')}</Badge> : null}
      {doc.source === 'PAYROLL_OFFICE' ? <Badge tone="neutral">{t('from-payroll')}</Badge> : null}
    </>
  );

  return (
    <div className="flex flex-col gap-4" data-personnel-file>
      {problem ? <Alert tone="danger" title={problem} /> : null}
      <div className="flex flex-wrap items-end gap-3">
        {admin && documents.length > 0 ? (
          <>
            <Field label={t('filter-type')} htmlFor="pf-type">
              <select id="pf-type" className={selectClass} value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
                <option value="">{t('all-types')}</option>
                {[...new Map(documents.map((doc) => [doc.type.id, doc.type])).values()].map((type) => (
                  <option key={type.id} value={type.id}>
                    {typeName(type)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('filter-visibility')} htmlFor="pf-visibility">
              <select
                id="pf-visibility"
                className={selectClass}
                value={visibilityFilter}
                onChange={(e) => setVisibilityFilter(e.target.value as '' | PersonnelVisibility)}
              >
                <option value="">{t('all-visibilities')}</option>
                <option value="EMPLOYEE_VISIBLE">{t('for-employee')}</option>
                <option value="INTERNAL">{t('internal')}</option>
              </select>
            </Field>
          </>
        ) : null}
        <div className="ms-auto">
          {(admin ? may.add : types.length > 0) ? (
            <Button onClick={openNew}>
              <Upload aria-hidden />
              {t('upload')}
            </Button>
          ) : null}
        </div>
      </div>
      {hiddenInternal > 0 ? <p className="text-sm text-fg-muted">{t('hidden-internal', { count: hiddenInternal })}</p> : null}
      {shown.length === 0 ? <ListEmpty icon={FileText} title={t('none')} text={admin ? undefined : t('none-own')} /> : null}
      {groups.map((group) => (
        <section key={group.type.id} className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">{typeName(group.type)}</h3>
          <ul className="flex flex-col gap-2">
            {group.docs.map((doc) => (
              <li
                key={doc.id}
                className="flex flex-wrap items-center gap-3 rounded-md border border-border px-4 py-3"
                data-personnel-document
              >
                <button type="button" className="min-w-0 flex-1 text-start" onClick={() => void open(doc)}>
                  <p className="flex flex-wrap items-center gap-2 font-medium text-fg-brand hover:underline">
                    {doc.file?.title ?? typeName(doc.type)}
                    {badges(doc)}
                  </p>
                  <p className="text-xs text-fg-muted">
                    {[
                      formatDate(new Date(doc.createdAt)),
                      doc.file && doc.file.versionNo > 1 ? t('version', { no: doc.file.versionNo }) : null,
                      doc.validUntil ? t('valid-until', { date: formatDay(doc.validUntil) }) : null,
                      doc.officialAt ? t('official') : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </button>
                {doc.mayManage ? (
                  <Button variant="outline" size="small" onClick={() => openEdit(doc)}>
                    {tCommon('change')}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ))}

      <Sheet
        open={sheet !== null}
        onClose={() => setSheet(null)}
        title={sheet?.kind === 'edit' ? t('change-document') : t('upload')}
        subtitle={sheet?.kind === 'edit' ? undefined : admin ? t('upload-subtitle') : t('upload-own-subtitle')}
        closeLabel={tUsers('close')}
        onSubmit={submit}
        footer={<SheetFooter onClose={() => setSheet(null)} busy={busy} label={sheet?.kind === 'edit' ? tCommon('save') : t('continue')} />}
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        <Field label={`${t('type')} *`} htmlFor="pf-doc-type" error={errors.fields.documentTypeId}>
          <select
            id="pf-doc-type"
            className={selectClass}
            value={form.typeId}
            onChange={(e) => setForm({ ...form, typeId: e.target.value })}
          >
            <option value="">{t('choose-type')}</option>
            {types.map((type) => (
              <option key={type.id} value={type.id}>
                {typeName(type)}
              </option>
            ))}
          </select>
        </Field>
        {admin ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">{t('visibility')} *</legend>
            {(['EMPLOYEE_VISIBLE', 'INTERNAL'] as const)
              .filter((value) => value === 'EMPLOYEE_VISIBLE' || may.internal)
              .map((value) => (
                <label key={value} className="flex items-start gap-2 text-sm">
                  <input
                    type="radio"
                    name="pf-visibility"
                    className="mt-1"
                    checked={form.visibility === value}
                    onChange={() => setForm({ ...form, visibility: value })}
                  />
                  <span>
                    <span className="font-medium">{value === 'INTERNAL' ? t('internal') : t('for-employee')}</span>
                    <span className="block text-xs text-fg-muted">
                      {value === 'INTERNAL' ? t('internal-hint') : t('for-employee-hint')}
                    </span>
                  </span>
                </label>
              ))}
            {errors.fields.visibility ? <p className="text-sm text-status-danger-fg">{errors.fields.visibility}</p> : null}
          </fieldset>
        ) : null}
        {sheet?.kind === 'edit' && !sheet.doc.officialAt ? (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.official} onChange={(e) => setForm({ ...form, official: e.target.checked })} />
            {t('mark-official')}
          </label>
        ) : null}
      </Sheet>

      {upload ? (
        <UploadDialog
          open
          onClose={() => {
            setUpload(null);
            onChanged();
          }}
          onUploaded={() => {
            setUpload(null);
            onChanged();
          }}
          target={{ recordType: 'PersonnelDocument', recordId: upload.id, purpose: 'file' }}
          subtitle={typeName(upload.type)}
          limits={upload.files.limits}
          fixedType={{ id: upload.type.id, validity: upload.type.validity }}
        />
      ) : null}
      {opened && opened.files.files[0] ? (
        <FileViewer
          fileId={opened.files.files[0].id}
          linkId={opened.files.files[0].linkId}
          limits={opened.files.limits}
          onClose={() => setOpened(null)}
          onChanged={() => {
            setOpened(null);
            onChanged();
          }}
        />
      ) : null}
    </div>
  );
}
