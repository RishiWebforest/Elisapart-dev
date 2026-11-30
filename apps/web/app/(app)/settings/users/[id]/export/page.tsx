// SA-24 Data export for a person (/settings/users/[id]/export, slice 2g part 2; DX-1 to DX-6, DP-3, DP-4).
import { isUuid, personDataExport } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { orNotFound } from '@/server/admin-page';
import { pageContext, requirePageSession } from '@/server/session';
import { PersonExport } from './person-export';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('system');
  return { title: `${t('data-export-for-a-person')} · ELISAPART` };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session } = await requirePageSession();
  if (!isUuid(id)) notFound();
  const ctx = await pageContext(session);
  const view = await orNotFound(() => personDataExport(ctx, id));
  return <PersonExport view={JSON.parse(JSON.stringify(view))} viewing={Boolean(ctx.viewAs)} />;
}
