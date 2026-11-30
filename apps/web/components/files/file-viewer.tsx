'use client';
// COM-17 File viewer & versions (frames 110:16594 desktop, 110:17257 phone, no preview 110:17586, older
// version 110:17906, download not permitted 110:18231). A drawer from the side on desktop, full screen
// on the phone. Preview with page turning (the frame has none; audit M05), the file's facts with its
// tags, the versions, download, a new version, editing title and tags, "remove from this record".
import type { FileDetail, FileVersionView } from '@elisapart/core';
import { ChevronLeft, ChevronRight, Download, FileText, Info, LoaderCircle, Pencil, Trash2, TriangleAlert, Upload } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Sheet } from '@/components/admin/sheet';
import { Alert } from '@/components/ui/alert';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DateField } from '@/components/ui/date-field';
import { selectClass } from '@/components/admin/form';
import { Field } from '@/components/ui/label';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDate, formatDateTime, formatDay } from '@/lib/format';
import { formatSize } from '@/lib/upload';
import { FileAcknowledgmentsSection } from '@/components/acknowledgments/file-acknowledgments';
import { HistoryButton } from '@/components/history/history-panel';
import { UploadDialog } from './upload-dialog';
import type { UploadLimits } from '@elisapart/core';

export function FileViewer({
  fileId,
  linkId,
  limits,
  onClose,
  onChanged,
  startPage = 1,
}: {
  /** The page to open on (a search hit inside the document). */
  startPage?: number;
  fileId: string;
  /** The link the viewer was opened from: "remove from this record" acts on it. */
  linkId: string;
  limits: UploadLimits;
  onClose: () => void;
  /** Something changed that the record's list shows (a version, a title, a removal). */
  onChanged: () => void;
}) {
  const t = useTranslations('files');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const [detail, setDetail] = useState<FileDetail | null>(null);
  const [versionNo, setVersionNo] = useState<number | null>(null);
  const [page, setPage] = useState(startPage);
  const [problem, setProblem] = useState<string | null>(null);
  const [mode, setMode] = useState<'view' | 'edit' | 'remove' | 'version'>('view');
  const [title, setTitle] = useState('');
  const [tags, setTags] = useState('');
  const [editType, setEditType] = useState<string | null>(null);
  const [editDate, setEditDate] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  /** Counts the reasons to read the file again (a new version, the pictures being made). */
  const [tick, setTick] = useState(0);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const loadKey = `${fileId}:${versionNo ?? 'current'}`;

  useEffect(() => {
    let alive = true;
    const params = new URLSearchParams({ from: linkId, ...(versionNo ? { version: String(versionNo) } : {}) });
    api<FileDetail>(`/files/${fileId}?${params.toString()}`).then(
      (next) => {
        if (!alive) return;
        setDetail(next);
        setProblem(null);
        setLoadedFor(loadKey);
      },
      () => {
        if (alive) setProblem(t('load-failed'));
      },
    );
    return () => {
      alive = false;
    };
  }, [fileId, linkId, versionNo, tick, loadKey, t]);

  // Another version shown: back to its first page.
  if (loadedFor !== null && loadedFor !== loadKey && page !== 1) setPage(1);

  // While the pictures are being made, look again now and then.
  const waiting = detail !== null && (detail.shown.state === 'checking' || detail.shown.preview === 'pending');
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => setTick((n) => n + 1), 3000);
    return () => clearInterval(timer);
  }, [waiting]);

  const shown: FileVersionView | undefined = detail?.shown;
  const current = detail?.versions.find((version) => version.current);
  const kindLabel = detail?.kind ? detail.kind.toUpperCase().replace('JPEG', 'JPG') : '';
  const line = shown
    ? [
        kindLabel,
        shown.pageCount ? t('pages', { count: shown.pageCount }) : null,
        formatSize(shown.sizeBytes, locale),
        t('version-short', { no: shown.versionNo }),
        formatDate(new Date(shown.uploadedAt)),
      ]
        .filter(Boolean)
        .join(' · ')
    : undefined;

  const save = async () => {
    if (!detail) return;
    setBusy(true);
    try {
      const next = await api<FileDetail>(`/files/${fileId}`, {
        method: 'PATCH',
        body: {
          version: detail.version,
          title,
          tags: tags
            .split(',')
            .map((tag) => tag.trim())
            .filter(Boolean),
          documentTypeId: editType,
          validUntil: editValidity === 'NONE' ? null : editDate || null,
        },
      });
      setDetail({ ...next, shown: detail.shown });
      setMode('view');
      onChanged();
    } catch (error) {
      setProblem(
        error instanceof ApiError && error.code === 'VERSION_CONFLICT'
          ? t('changed-meanwhile')
          : error instanceof ApiError && error.details.some((detail) => detail.field === 'validUntil')
            ? t('valid-until-missing')
            : t('save-failed'),
      );
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await api(`/files/${fileId}/links/${linkId}/remove`, { method: 'POST', body: { reason: reason.trim() || null } });
      onChanged();
      onClose();
    } catch {
      setProblem(t('save-failed'));
      setBusy(false);
    }
  };

  // FL-12: a file keeps a document type that was deactivated since; it stays in the choice, and its rule
  // for the validity date stays in force.
  const keptType =
    detail?.documentType && !detail.documentTypes.some((type) => type.id === detail.documentType?.id) ? detail.documentType : null;
  const editValidity =
    detail?.documentTypes.find((type) => type.id === editType)?.validity ?? (keptType?.id === editType ? keptType.validity : 'NONE');
  const downloadHref = shown ? `/api/v1/files/${fileId}/versions/${shown.versionNo}/content` : undefined;
  const canDownload = Boolean(detail?.may.download && shown && shown.state !== 'checking');

  const footer = !detail ? null : mode === 'edit' ? (
    <>
      <Button variant="outline" onClick={() => setMode('view')}>
        {tCommon('cancel')}
      </Button>
      <Button disabled={busy} onClick={() => void save()}>
        {tCommon('save')}
      </Button>
    </>
  ) : mode === 'remove' ? (
    <>
      <Button variant="outline" onClick={() => setMode('view')}>
        {tCommon('cancel')}
      </Button>
      <Button variant="destructive" disabled={busy} onClick={() => void remove()}>
        {t('remove-confirm')}
      </Button>
    </>
  ) : (
    <>
      {shown && !shown.current ? (
        <Button variant="outline" onClick={() => setVersionNo(null)}>
          {t('go-to-current')}
        </Button>
      ) : detail.may.newVersion ? (
        <Button variant="outline" onClick={() => setMode('version')}>
          <Upload aria-hidden />
          {t('upload-a-new-version')}
        </Button>
      ) : null}
      {canDownload ? (
        <a href={downloadHref} download className={buttonVariants({ variant: 'primary' })}>
          <Download aria-hidden />
          {t('download')}
        </a>
      ) : (
        <Button disabled>
          <Download aria-hidden />
          {t('download')}
        </Button>
      )}
    </>
  );

  return (
    <>
      <Sheet
        open
        onClose={onClose}
        title={detail ? detail.title : t('file')}
        subtitle={line}
        closeLabel={tCommon('close')}
        onSubmit={() => undefined}
        footer={footer}
      >
        <div data-file-viewer className="flex flex-col gap-4">
          {problem ? <Alert tone="danger" title={problem} /> : null}
          {!detail || !shown ? (
            <p className="flex items-center gap-2 text-sm text-fg-muted">
              <LoaderCircle aria-hidden className="size-4 animate-spin" />
              {t('loading')}
            </p>
          ) : (
            <>
              {!shown.current && current ? (
                <Alert tone="warning" title={t('older-shown', { no: shown.versionNo, date: formatDate(new Date(shown.uploadedAt)) })}>
                  {t('older-shown-text', { no: current.versionNo, date: formatDate(new Date(current.uploadedAt)) })}
                </Alert>
              ) : null}
              {detail.expired && detail.validUntil ? (
                <Alert tone="warning" title={t('expired', { date: formatDay(detail.validUntil) })}>
                  {t('expired-text')}
                </Alert>
              ) : null}
              {!detail.may.download ? (
                <Alert tone="neutral" title={t('download-not-permitted')}>
                  {t('view-only-text')}
                </Alert>
              ) : null}

              {mode === 'view' ? (
                <div className="-mt-1 flex flex-wrap gap-1" data-file-actions>
                  {detail.may.remove ? (
                    <Button variant="ghost" onClick={() => setMode('remove')}>
                      <Trash2 aria-hidden />
                      {t('remove')}
                    </Button>
                  ) : null}
                  {detail.may.edit ? (
                    <Button
                      variant="ghost"
                      onClick={() => {
                        setTitle(detail.title);
                        setTags(detail.tags.join(', '));
                        setEditType(detail.documentType?.id ?? null);
                        setEditDate(detail.validUntil ?? '');
                        setMode('edit');
                      }}
                    >
                      <Pencil aria-hidden />
                      {t('edit')}
                    </Button>
                  ) : null}
                  <HistoryButton type="File" id={fileId} variant="ghost" />
                </div>
              ) : null}
              {mode === 'view' && detail.shown.current ? (
                <FileAcknowledgmentsSection fileId={fileId} title={detail.title} version={detail.shown.versionNo} />
              ) : null}
              {mode === 'edit' ? (
                <div className="flex flex-col gap-3">
                  <Field label={t('title')} htmlFor="file-title">
                    <Input id="file-title" value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} />
                  </Field>
                  <Field label={t('tags')} htmlFor="file-tags" hint={t('tags-hint')}>
                    <Input id="file-tags" value={tags} maxLength={400} onChange={(event) => setTags(event.target.value)} />
                  </Field>
                  <Field label={t('document-type')} htmlFor="file-type">
                    <select
                      id="file-type"
                      className={selectClass}
                      value={editType ?? ''}
                      onChange={(event) => setEditType(event.target.value || null)}
                    >
                      <option value="">—</option>
                      {keptType ? (
                        <option value={keptType.id}>
                          {t('type-no-longer-offered', { label: locale === 'en' && keptType.labelEn ? keptType.labelEn : keptType.label })}
                        </option>
                      ) : null}
                      {detail.documentTypes.map((type) => (
                        <option key={type.id} value={type.id}>
                          {locale === 'en' && type.labelEn ? type.labelEn : type.label}
                        </option>
                      ))}
                    </select>
                  </Field>
                  {editValidity === 'NONE' ? null : (
                    <Field
                      label={editValidity === 'REQUIRED' ? t('valid-until-required') : t('valid-until-optional')}
                      htmlFor="file-valid-until"
                    >
                      <DateField id="file-valid-until" value={editDate} onChange={setEditDate} />
                    </Field>
                  )}
                </div>
              ) : null}
              {mode === 'remove' ? (
                <div className="flex flex-col gap-3" data-remove-confirm>
                  <Alert tone="warning" title={t('remove-title')}>
                    {t('remove-text')}
                  </Alert>
                  <Field label={t('reason-optional')} htmlFor="remove-reason">
                    <Input id="remove-reason" value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} />
                  </Field>
                </div>
              ) : null}

              <Preview fileId={fileId} version={shown} kindLabel={kindLabel} page={page} setPage={setPage} />

              <dl className="divide-y divide-border text-sm">
                <Row label={t('document-type')}>
                  {detail.documentType
                    ? locale === 'en' && detail.documentType.labelEn
                      ? detail.documentType.labelEn
                      : detail.documentType.label
                    : '—'}
                </Row>
                <Row label={t('hotel')}>{detail.unitName}</Row>
                <Row label={t('linked-to')}>
                  <ul className="flex flex-col gap-0.5">
                    {detail.records.map((record) => (
                      <li key={record.label}>
                        {record.href ? (
                          <a href={record.href} className="text-fg-brand underline-offset-4 hover:underline">
                            {record.label}
                          </a>
                        ) : (
                          record.label
                        )}
                      </li>
                    ))}
                  </ul>
                </Row>
                <Row label={t('tags')}>{detail.tags.length > 0 ? detail.tags.join(', ') : '—'}</Row>
                {detail.validUntil || (detail.documentType && detail.documentType.validity !== 'NONE') ? (
                  <Row label={t('valid-until')}>
                    <span data-valid-until className={detail.expired ? 'font-medium text-status-warning-fg' : undefined}>
                      {detail.validUntil ? formatDay(detail.validUntil) : '—'}
                    </span>
                  </Row>
                ) : null}
              </dl>

              <section className="flex flex-col gap-2">
                <h3 className="text-sm font-semibold">{t('versions')}</h3>
                <ul className="flex flex-col gap-1.5" data-versions>
                  {detail.versions.map((version) => (
                    <li key={version.versionNo}>
                      <button
                        type="button"
                        onClick={() => setVersionNo(version.current ? null : version.versionNo)}
                        aria-current={version.versionNo === shown.versionNo ? 'true' : undefined}
                        className={cn(
                          'flex w-full items-start gap-3 rounded-md border px-3 py-2 text-start',
                          version.versionNo === shown.versionNo ? 'border-primary bg-primary-subtle' : 'border-border hover:bg-muted',
                        )}
                      >
                        <FileText aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted" />
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-sm">{version.fileName}</span>
                          <span className="text-xs text-fg-muted">
                            {[
                              t('version-short', { no: version.versionNo }),
                              formatDateTime(new Date(version.uploadedAt)),
                              version.uploadedBy,
                              version.note,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        </span>
                        <span
                          className={cn(
                            'shrink-0 rounded-full px-2 py-0.5 text-xs',
                            version.current ? 'bg-status-success-bg text-status-success-fg' : 'bg-muted text-fg-muted',
                          )}
                        >
                          {version.current ? t('current') : t('replaced')}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            </>
          )}
        </div>
      </Sheet>
      {mode === 'version' && detail ? (
        <UploadDialog
          open
          onClose={() => setMode('view')}
          onUploaded={() => {
            setVersionNo(null);
            setTick((n) => n + 1);
            onChanged();
          }}
          target={{ fileId }}
          subtitle={detail.title}
          limits={limits}
          validity={detail.documentType?.validity ?? 'NONE'}
        />
      ) : null}
    </>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[7rem_1fr] gap-3 py-2">
      <dt className="text-fg-muted">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

function Preview({
  fileId,
  version,
  kindLabel,
  page,
  setPage,
}: {
  fileId: string;
  version: FileVersionView;
  kindLabel: string;
  page: number;
  setPage: (page: number) => void;
}) {
  const t = useTranslations('files');
  const box = 'flex min-h-48 flex-col items-center justify-center gap-2 rounded-md bg-muted p-4 text-center text-sm text-fg-muted';
  if (version.state === 'checking') {
    return (
      <div className={box} data-preview="checking">
        <LoaderCircle aria-hidden className="size-5 animate-spin" />
        {t('checking-long')}
      </div>
    );
  }
  if (version.preview === 'pending') {
    return (
      <div className={box} data-preview="pending">
        <LoaderCircle aria-hidden className="size-5 animate-spin" />
        {t('preview-pending')}
      </div>
    );
  }
  if (version.preview !== 'ready') {
    return (
      <div className={box} data-preview={version.preview}>
        {version.preview === 'failed' ? <TriangleAlert aria-hidden className="size-5" /> : <Info aria-hidden className="size-5" />}
        {version.preview === 'failed' ? t('preview-failed') : t('no-preview-for', { kind: kindLabel })}
      </div>
    );
  }
  const pages = version.previewPages;
  return (
    <div className="flex flex-col gap-2" data-preview="ready">
      <div className="overflow-hidden rounded-md border border-border bg-muted">
        {/* eslint-disable-next-line @next/next/no-img-element -- a picture the portal makes per version, behind the rights check */}
        <img
          src={`/api/v1/files/${fileId}/versions/${version.versionNo}/pages/${page}`}
          alt={t('document-page', { page, count: version.pageCount ?? pages })}
          className="mx-auto block h-auto max-h-[60dvh] w-auto max-w-full"
        />
      </div>
      {pages > 1 || (version.pageCount ?? 1) > 1 ? (
        <div className="flex items-center justify-between gap-2 text-sm">
          <Button variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label={t('previous-page')}>
            <ChevronLeft aria-hidden />
          </Button>
          <span data-page>{t('document-page', { page, count: version.pageCount ?? pages })}</span>
          <Button variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)} aria-label={t('next-page')}>
            <ChevronRight aria-hidden />
          </Button>
        </div>
      ) : null}
      {version.pageCount && version.pageCount > pages ? (
        <p className="text-xs text-fg-muted">{t('first-pages-only', { count: pages })}</p>
      ) : null}
    </div>
  );
}
