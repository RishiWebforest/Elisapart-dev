'use client';
// A hotel's logo on SA-03 (slice 2c, LG-1, decision D-9): the picture on the background it is for, its
// name and version, and for who manages hotels "Upload" or "Replace" (a new version) and "Versions"
// (the viewer, with "Remove": back to the group's logo).
import type { FileTile, RecordFiles } from '@elisapart/core';
import { History, LoaderCircle, Upload } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { FileViewer } from './file-viewer';
import { UploadDialog } from './upload-dialog';

export function LogoRow({ unitId, variant, initial }: { unitId: string; variant: 'light' | 'dark'; initial: RecordFiles }) {
  const t = useTranslations('files');
  const router = useRouter();
  const purpose = variant === 'light' ? 'logo' : 'logo-dark';
  const [data, setData] = useState(initial);
  const [adding, setAdding] = useState(false);
  const [viewing, setViewing] = useState(false);
  const logo: FileTile | undefined = data.files[0];

  const reload = async () => {
    setData(await api<RecordFiles>(`/records/Unit/${unitId}/files?purpose=${purpose}`, { background: true }));
    // The shell's logo follows the hotel's.
    router.refresh();
  };

  // While the picture is being made, look again every few seconds.
  const waiting = Boolean(logo && !logo.thumbnail);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      api<RecordFiles>(`/records/Unit/${unitId}/files?purpose=${purpose}`, { background: true }).then(
        (next) => {
          setData(next);
          if (next.files[0]?.thumbnail) router.refresh();
        },
        () => undefined,
      );
    }, 3000);
    return () => clearInterval(timer);
  }, [waiting, unitId, purpose, router]);

  return (
    <div className="flex flex-col gap-2" data-logo={variant}>
      {logo ? (
        <div className="flex flex-wrap items-center gap-3">
          <span
            className={cn(
              'flex h-14 min-w-28 items-center justify-center rounded-md border border-border px-3',
              variant === 'dark' ? 'bg-[#524d4d]' : 'bg-white',
            )}
          >
            {logo.thumbnail ? (
              // eslint-disable-next-line @next/next/no-img-element -- the hotel's own logo, a picture the portal makes
              <img
                src={`/api/v1/units/${unitId}/logo?variant=${variant}&v=${logo.versionNo}`}
                alt={t('logo-of-hotel')}
                className="max-h-10 w-auto"
              />
            ) : (
              <LoaderCircle aria-label={t('checking')} className="size-4 animate-spin text-fg-muted" />
            )}
          </span>
          <span className="text-sm">
            {logo.title}
            <span className="block text-xs text-fg-muted">{t('version-short', { no: logo.versionNo })}</span>
          </span>
        </div>
      ) : (
        <span className="text-sm">{t('logo-group')}</span>
      )}
      <div className="flex flex-wrap gap-2">
        {data.may.add ? (
          <Button variant="outline" onClick={() => setAdding(true)}>
            <Upload aria-hidden />
            {logo ? t('replace') : t('upload')}
          </Button>
        ) : null}
        {logo ? (
          <Button variant="ghost" onClick={() => setViewing(true)}>
            <History aria-hidden />
            {t('versions')}
          </Button>
        ) : null}
      </div>
      {adding ? (
        <UploadDialog
          open
          onClose={() => setAdding(false)}
          onUploaded={() => void reload()}
          target={{ recordType: 'Unit', recordId: unitId, purpose }}
          subtitle={variant === 'light' ? t('logo-light') : t('logo-dark')}
          limits={data.limits}
        />
      ) : null}
      {viewing && logo ? (
        <FileViewer
          fileId={logo.id}
          linkId={logo.linkId}
          limits={data.limits}
          onClose={() => setViewing(false)}
          onChanged={() => void reload()}
        />
      ) : null}
    </div>
  );
}
