'use client';
// The files of a record (slice 2c, D-1): tiles with a type icon, name, version and date, the state of
// the virus check, and "Add files" for who may add. A record page puts this block where its files
// belong (AGENT.md §13). While a file is being checked the block looks again every few seconds.
import type { FileTile, RecordFiles } from '@elisapart/core';
import { FileImage, FileSpreadsheet, FileText, Paperclip, Plus, ShieldQuestion, LoaderCircle } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useEffect, useState } from 'react';
import { Panel } from '@/components/admin/panel';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { formatSize } from '@/lib/upload';
import { FileViewer } from './file-viewer';
import { UploadDialog, type UploadTarget } from './upload-dialog';

const ICONS = { image: FileImage, pdf: FileText, document: FileText, sheet: FileSpreadsheet } as const;

function Tile({ file, onOpen }: { file: FileTile; onOpen: () => void }) {
  const t = useTranslations('files');
  const locale = useLocale();
  const Icon = ICONS[file.icon];
  const meta = `v${file.versionNo} · ${formatDate(new Date(file.uploadedAt))} · ${formatSize(file.sizeBytes, locale)}`;
  const body = (
    <>
      {file.thumbnail ? (
        // eslint-disable-next-line @next/next/no-img-element -- a picture the portal makes per version, behind the rights check
        <img src={file.thumbnail} alt="" className="size-10 shrink-0 rounded-md bg-muted object-cover" />
      ) : (
        <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted text-fg-muted">
          <Icon aria-hidden className="size-5" />
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-medium">{file.title}</span>
        <span className="text-xs text-fg-muted">
          {meta}
          {file.uploadedBy ? ` · ${file.uploadedBy}` : ''}
        </span>
      </span>
      {file.state === 'checking' ? (
        <span className="flex shrink-0 items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs text-fg-muted">
          <LoaderCircle aria-hidden className="size-3 animate-spin" />
          {t('checking')}
        </span>
      ) : file.state === 'not-checked' ? (
        <span
          title={t('not-checked-hint')}
          className="flex shrink-0 items-center gap-1 rounded-full bg-status-warning-bg px-2 py-0.5 text-xs text-status-warning-fg"
        >
          <ShieldQuestion aria-hidden className="size-3" />
          {t('not-checked')}
        </span>
      ) : null}
    </>
  );
  // A tap opens the viewer (COM-17).
  return (
    <li data-file={file.state}>
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full items-center gap-3 rounded-md border border-border bg-surface px-3 py-2 text-start hover:border-border-control"
      >
        {body}
      </button>
    </li>
  );
}

export function FilesBlock({
  target,
  subtitle,
  initial,
  title,
  open = null,
}: {
  target: UploadTarget;
  subtitle: string;
  initial: RecordFiles;
  /** The block's heading; "Files" without it (a checklist item: "Photos"). */
  title?: string;
  /** A file to open at once, at a page (a search hit, slice 2f SE-7). */
  open?: { fileId: string; page: number | null } | null;
}) {
  const t = useTranslations('files');
  const [data, setData] = useState(initial);
  const [adding, setAdding] = useState(false);
  const [viewing, setViewing] = useState<FileTile | null>(() =>
    open ? (initial.files.find((file) => file.id === open.fileId) ?? null) : null,
  );
  const router = useRouter();
  const path = `/records/${target.recordType}/${target.recordId}/files${target.purpose ? `?purpose=${target.purpose}` : ''}`;

  const reload = useCallback(async () => {
    setData(await api<RecordFiles>(path, { background: true }));
  }, [path]);

  // Look again while a file is being checked or its pictures are being made.
  const checking = data.files.some((file) => file.state === 'checking' || file.previewPending);
  useEffect(() => {
    if (!checking) return;
    const timer = setInterval(() => void reload().catch(() => undefined), 3000);
    return () => clearInterval(timer);
  }, [checking, reload]);

  return (
    <Panel
      title={title ?? t('files')}
      actions={
        data.may.add ? (
          <Button variant="outline" onClick={() => setAdding(true)}>
            <Plus aria-hidden />
            {t('add-files')}
          </Button>
        ) : null
      }
    >
      <div data-files-block>
        {data.files.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-fg-muted">
            <Paperclip aria-hidden className="size-4" />
            {t('none-yet')}
          </p>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2">
            {data.files.map((file) => (
              <Tile key={file.linkId} file={file} onOpen={() => setViewing(file)} />
            ))}
          </ul>
        )}
      </div>
      {/* On the page only while open: its closed copy would repeat the record's name in the page's text. */}
      {data.may.add && adding ? (
        <UploadDialog
          open={adding}
          onClose={() => setAdding(false)}
          onUploaded={() => {
            void reload();
            // The record's history on the same page names the new files.
            router.refresh();
          }}
          target={target}
          subtitle={subtitle}
          limits={data.limits}
        />
      ) : null}
      {viewing ? (
        <FileViewer
          fileId={viewing.id}
          linkId={viewing.linkId}
          startPage={open && open.fileId === viewing.id ? (open.page ?? 1) : 1}
          limits={data.limits}
          onClose={() => setViewing(null)}
          onChanged={() => {
            void reload();
            router.refresh();
          }}
        />
      ) : null}
    </Panel>
  );
}
