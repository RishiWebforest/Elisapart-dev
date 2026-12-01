'use client';
// COM-18 Upload (frames 110:19079 desktop, 110:19630 phone, too large 110:20337, duplicate 110:20698,
// offline 110:19971). Opened from a record's files block. Camera or file, several files; each file is
// checked here against the limits the server sent, then announced and sent with its own progress bar.
// The record fixes hotel and link (plan, row 14); visibility comes with steps 3 and 9 (D-7). Without a
// connection the dialog keeps everything and says so; nothing is queued (decision 5 of 25 Nov).
import type { DuplicateOffer, FileTile, UploadLimits } from '@elisapart/core';
import { Camera, CircleAlert, CircleCheck, FileText, ImageIcon, Info, LoaderCircle, Upload, WifiOff, X } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState, useSyncExternalStore, type DragEvent } from 'react';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DateField } from '@/components/ui/date-field';
import { selectClass } from '@/components/admin/form';
import { Field } from '@/components/ui/label';
import { ApiError } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { newId } from '@/lib/ids';
import { online } from '@/lib/pwa';
import { announce, formatSize, sendContent, sha256Hex } from '@/lib/upload';
import { cn } from '@/lib/cn';

type ItemState = 'waiting' | 'sending' | 'done' | 'error' | 'duplicate';
interface Item {
  key: string;
  file: File;
  source: 'UPLOAD' | 'CAMERA';
  state: ItemState;
  progress: number;
  error?: string;
  duplicate?: DuplicateOffer;
  uploadId?: string;
}

export interface UploadTarget {
  recordType: string;
  recordId: string;
  purpose?: string;
}

/** A new version of a file (FL-6): one file, with a note instead of tags. */
export interface NewVersionTarget {
  fileId: string;
}

export function UploadDialog({
  open,
  onClose,
  onUploaded,
  target,
  subtitle,
  limits,
  validity: versionValidity = 'NONE',
  fixedType,
}: {
  open: boolean;
  onClose: () => void;
  /** Called with the files that are stored, when the dialog is done. */
  onUploaded: (files: FileTile[]) => void;
  target: UploadTarget | NewVersionTarget;
  subtitle: string;
  limits: UploadLimits;
  /** A new version: whether its document type asks for a validity date (VD-1). */
  validity?: 'NONE' | 'OPTIONAL' | 'REQUIRED';
  /** Step 3, part 2: the type is the record's own (a personnel document): not offered, and one file. */
  fixedType?: { id: string; validity: 'NONE' | 'OPTIONAL' | 'REQUIRED' };
}) {
  const t = useTranslations('upload');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const isOnline = useSyncExternalStore(online.subscribe, online.get, online.server);
  const [items, setItems] = useState<Item[]>([]);
  const [tags, setTags] = useState('');
  const [note, setNote] = useState('');
  const newVersion = 'fileId' in target;
  // DT-1: one document type for the files of this upload; chosen by their kind until the person picks one.
  const [pickedType, setPickedType] = useState<string | null>(null);
  const [validUntil, setValidUntil] = useState('');
  const [dateProblem, setDateProblem] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const stored = useRef<FileTile[]>([]);
  const cameraInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const endings = limits.kinds.flatMap((kind) => kind.endings);
  const kindsText = limits.kinds.map((kind) => kind.key.toUpperCase().replace('JPEG', 'JPG')).join(', ');
  const maxText = formatSize(limits.maxBytes, locale);

  /** UP-1 in the browser: what the server would refuse is refused before anything travels. */
  const precheck = (file: File): string | undefined => {
    if (file.size === 0) return t('empty-file');
    if (file.size > limits.maxBytes) return t('too-large', { size: formatSize(file.size, locale), max: maxText });
    if (!endings.some((ending) => file.name.toLowerCase().endsWith(ending))) return t('type-not-allowed', { kinds: kindsText });
    return undefined;
  };

  const add = (files: FileList | null, source: Item['source']) => {
    if (!files) return;
    const next = [...files].map((file): Item => {
      const error = precheck(file);
      return { key: newId(), file, source, state: error ? 'error' : 'waiting', progress: 0, error };
    });
    setItems((current) => (newVersion || fixedType ? next.slice(0, 1) : [...current, ...next].slice(0, 10)));
  };

  const update = (key: string, patch: Partial<Item>) =>
    setItems((current) => current.map((item) => (item.key === key ? { ...item, ...patch } : item)));

  const explain = (error: unknown): string => {
    if (!(error instanceof ApiError)) return t('failed');
    switch (error.code) {
      case 'FILE_TOO_LARGE':
        return t('too-large-plain', { max: maxText });
      case 'FILE_TYPE_NOT_ALLOWED':
        return t('type-not-allowed', { kinds: kindsText });
      case 'NETWORK':
        return t('no-connection-failed');
      case 'INVALID_STATE':
        return t('record-closed');
      case 'PAYLOAD_TOO_LARGE':
        return t('too-large-plain', { max: maxText });
      default:
        return t('failed');
    }
  };

  /** Announce and send one file. `choice` answers the "same file exists" question. */
  const send = async (item: Item, choice: 'ask' | 'link' | 'new' = 'ask') => {
    update(item.key, { state: 'sending', progress: 0, error: undefined, duplicate: undefined });
    try {
      const uploadId = item.uploadId ?? newId();
      update(item.key, { uploadId });
      const result = await announce(uploadId, {
        fileName: item.file.name,
        sizeBytes: item.file.size,
        sha256: await sha256Hex(item.file),
        target,
        tags: tags
          .split(',')
          .map((tag) => tag.trim())
          .filter(Boolean),
        source: item.source,
        // A new version is never a "same file elsewhere" question.
        onDuplicate: newVersion ? 'new' : choice,
        ...(newVersion ? {} : { documentTypeId: typeId }),
        validUntil: validity === 'NONE' ? null : validUntil || null,
        ...(newVersion && note.trim() ? { note: note.trim() } : {}),
      });
      if (result.status === 'duplicate') {
        update(item.key, { state: 'duplicate', duplicate: result.duplicate });
        return;
      }
      if (result.status === 'linked' || result.status === 'completed') {
        stored.current.push(result.file);
        update(item.key, { state: 'done', progress: 1 });
        return;
      }
      const file = await sendContent(uploadId, item.file, (share) => update(item.key, { progress: share }));
      stored.current.push(file);
      update(item.key, { state: 'done', progress: 1 });
    } catch (error) {
      update(item.key, { state: 'error', error: explain(error) });
    }
  };

  const sendAll = async () => {
    if (validity === 'REQUIRED' && !validUntil) {
      setDateProblem(true);
      return;
    }
    setDateProblem(false);
    setBusy(true);
    for (const item of items.filter((entry) => entry.state === 'waiting')) await send(item);
    setBusy(false);
  };

  const finish = () => {
    if (stored.current.length > 0) onUploaded(stored.current);
    stored.current = [];
    setItems([]);
    setTags('');
    setNote('');
    setPickedType(null);
    setValidUntil('');
    setDateProblem(false);
    onClose();
  };

  const images = items.length > 0 && items.every((item) => item.file.type.startsWith('image/'));
  const typeId =
    fixedType?.id ?? pickedType ?? (images ? limits.defaultType.image : limits.defaultType.other) ?? limits.documentTypes[0]?.id ?? null;
  const chosenType = limits.documentTypes.find((type) => type.id === typeId);
  const validity = newVersion ? versionValidity : (fixedType?.validity ?? chosenType?.validity ?? 'NONE');
  const typeLabel = (type: { label: string; labelEn: string | null }) => (locale === 'en' && type.labelEn ? type.labelEn : type.label);

  const waiting = items.filter((item) => item.state === 'waiting').length;
  const allDone = items.length > 0 && items.every((item) => item.state === 'done' || item.state === 'error');

  const drop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    add(event.dataTransfer.files, 'UPLOAD');
  };

  return (
    <BottomSheet
      open={open}
      onClose={finish}
      title={newVersion ? t('new-version') : t('upload-files')}
      subtitle={subtitle}
      closeLabel={tCommon('close')}
      footer={
        <div className="flex w-full flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={finish}>
            {allDone ? tCommon('close') : tCommon('cancel')}
          </Button>
          {allDone ? null : (
            <Button disabled={busy || waiting === 0 || !isOnline} onClick={() => void sendAll()}>
              <Upload aria-hidden />
              {t('upload-count', { count: waiting })}
            </Button>
          )}
        </div>
      }
    >
      <div className="flex flex-col gap-4" data-upload-dialog>
        {isOnline ? null : (
          <div
            role="status"
            className="flex gap-2 rounded-md border border-status-warning-fg/40 bg-status-warning-bg p-3 text-sm text-status-warning-fg"
          >
            <WifiOff aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span>
              <span className="font-medium">{t('offline-title')}</span> {t('offline-text')}
            </span>
          </div>
        )}
        <div
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={drop}
          className={cn(
            'flex flex-col items-center gap-2 rounded-md border-2 border-dashed p-4 text-center',
            dragging ? 'border-primary bg-primary-subtle' : 'border-border-control',
          )}
        >
          <Upload aria-hidden className="size-5 text-fg-muted" />
          <p className="text-sm font-medium">{t('drop-or-choose')}</p>
          <p className="text-xs text-fg-muted">{t('limits', { kinds: kindsText, max: maxText })}</p>
          <div className="mt-1 flex flex-wrap justify-center gap-2">
            <Button variant="outline" onClick={() => cameraInput.current?.click()}>
              <Camera aria-hidden />
              {t('camera')}
            </Button>
            <Button variant="outline" onClick={() => fileInput.current?.click()}>
              <FileText aria-hidden />
              {t('choose-file')}
            </Button>
          </div>
          <input
            ref={cameraInput}
            type="file"
            accept="image/*"
            capture="environment"
            className="sr-only"
            tabIndex={-1}
            data-camera-input
            onChange={(event) => {
              add(event.target.files, 'CAMERA');
              event.target.value = '';
            }}
          />
          <input
            ref={fileInput}
            type="file"
            multiple={!newVersion && !fixedType}
            accept={endings.join(',')}
            className="sr-only"
            tabIndex={-1}
            data-file-input
            onChange={(event) => {
              add(event.target.files, 'UPLOAD');
              event.target.value = '';
            }}
          />
        </div>

        {items.length > 0 ? (
          <ul className="flex flex-col gap-2">
            {items.map((item) => (
              <li
                key={item.key}
                data-upload-item={item.state}
                className={cn(
                  'rounded-md border p-3',
                  item.state === 'error' ? 'border-status-danger-fg/50 bg-status-danger-bg' : 'border-border',
                )}
              >
                <div className="flex items-center gap-2">
                  {item.file.type.startsWith('image/') ? (
                    <ImageIcon aria-hidden className="size-4 shrink-0 text-fg-muted" />
                  ) : (
                    <FileText aria-hidden className="size-4 shrink-0 text-fg-muted" />
                  )}
                  <span className="min-w-0 flex-1 truncate text-sm">{item.file.name}</span>
                  <span className="shrink-0 text-xs text-fg-muted">{formatSize(item.file.size, locale)}</span>
                  {item.state === 'done' ? (
                    <CircleCheck aria-label={t('stored')} className="size-4 shrink-0 text-status-success-fg" />
                  ) : null}
                  {item.state === 'sending' ? <LoaderCircle aria-hidden className="size-4 shrink-0 animate-spin text-fg-muted" /> : null}
                  {item.state === 'waiting' || item.state === 'error' ? (
                    <button
                      type="button"
                      aria-label={t('remove-from-list')}
                      className="rounded-sm p-1 text-fg-muted hover:bg-muted"
                      onClick={() => setItems((current) => current.filter((entry) => entry.key !== item.key))}
                    >
                      <X aria-hidden className="size-4" />
                    </button>
                  ) : null}
                </div>
                {item.state === 'sending' ? (
                  <div
                    className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(item.progress * 100)}
                  >
                    <div className="h-full bg-primary transition-[width]" style={{ width: `${Math.round(item.progress * 100)}%` }} />
                  </div>
                ) : null}
                {item.state === 'error' && item.error ? (
                  <p className="mt-1 flex items-start gap-1 text-xs text-status-danger-fg">
                    <CircleAlert aria-hidden className="mt-0.5 size-3 shrink-0" />
                    {item.error}
                  </p>
                ) : null}
                {item.state === 'duplicate' && item.duplicate ? (
                  <div className="mt-2 flex flex-col gap-2 text-sm" data-duplicate>
                    <p className="flex items-start gap-2">
                      <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted" />
                      <span>
                        <span className="font-medium">{t('same-file-exists')}</span>{' '}
                        {t('same-file-text', {
                          name: item.duplicate.title,
                          date: item.duplicate.uploadedAt ? formatDate(new Date(item.duplicate.uploadedAt)) : '',
                          person: item.duplicate.uploadedBy ?? '—',
                          records: item.duplicate.records.join(', '),
                        })}
                      </span>
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button variant="outline" onClick={() => void send(item, 'link')}>
                        {t('link-existing')}
                      </Button>
                      <Button variant="ghost" onClick={() => void send(item, 'new')}>
                        {t('upload-anyway')}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}

        {newVersion || fixedType || limits.documentTypes.length === 0 ? null : (
          <Field label={t('document-type')} htmlFor="upload-type">
            <select id="upload-type" className={selectClass} value={typeId ?? ''} onChange={(event) => setPickedType(event.target.value)}>
              {limits.documentTypes.map((type) => (
                <option key={type.id} value={type.id}>
                  {typeLabel(type)}
                </option>
              ))}
            </select>
          </Field>
        )}
        {validity === 'NONE' ? null : (
          <Field
            label={validity === 'REQUIRED' ? t('valid-until-required') : t('valid-until-optional')}
            htmlFor="upload-valid-until"
            error={dateProblem ? t('valid-until-missing') : undefined}
          >
            <DateField id="upload-valid-until" value={validUntil} onChange={setValidUntil} invalid={dateProblem} />
          </Field>
        )}
        {newVersion ? (
          <Field label={t('note')} htmlFor="upload-note" hint={t('note-hint')}>
            <Input id="upload-note" value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} />
          </Field>
        ) : (
          <Field label={t('tags')} htmlFor="upload-tags" hint={t('tags-hint')}>
            <Input id="upload-tags" value={tags} maxLength={400} onChange={(event) => setTags(event.target.value)} />
          </Field>
        )}
      </div>
    </BottomSheet>
  );
}
