// EMP-07 Zeitkorrektur (/time/corrections/[id]; build step 6, part 3): a correction for the person it is about, or for
// who may decide it (`correctionDetail`; anyone else "not found", R-19). While an automatic request waits for the
// person, the page is the completion form (EMP-06 "auto-created", T-35).
import { correctionDetail, isUuid, recordFiles } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { orNotFound } from '@/server/admin-page';
import { requirePage } from '@/server/pages';
import { CorrectionPage } from './correction-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('mytime');
  return { title: `${t('correction')} · ELISAPART` };
}

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const raw = await searchParams;
  if (!isUuid(id)) notFound();
  const { ctx } = await requirePage();
  const detail = await orNotFound(() => correctionDetail(ctx, id));
  const files = await recordFiles(ctx, 'CorrectionRequest', id);
  return <CorrectionPage detail={JSON.parse(JSON.stringify(detail))} files={JSON.parse(JSON.stringify(files))} sent={raw.sent === '1'} />;
}
