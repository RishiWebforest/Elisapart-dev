// COM-12 Checklist run (/tasks/[id]/checklist): the items of a checklist task, with the photos of the
// items that need one (file place ChecklistItem / photo).
import { getChecklist, isUuid, recordFiles } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { orNotFound } from '@/server/admin-page';
import { pageContext, requirePageSession } from '@/server/session';
import { ChecklistRun } from './checklist-run';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('tasks');
  return { title: `${t('checklist')} · ELISAPART` };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const { session } = await requirePageSession();
  const ctx = await pageContext(session);
  const run = await orNotFound(() => getChecklist(ctx, id));
  const photos = Object.fromEntries(
    await Promise.all(
      run.items
        .filter((item) => item.photoRequired)
        .map(async (item) => [item.id, await recordFiles(ctx, 'ChecklistItem', item.id, 'photo')] as const),
    ),
  );
  return <ChecklistRun initial={JSON.parse(JSON.stringify(run))} photos={JSON.parse(JSON.stringify(photos))} />;
}
