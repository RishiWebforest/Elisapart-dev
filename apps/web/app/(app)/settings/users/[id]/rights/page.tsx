// SA-05 Rights editor (/settings/users/[id]/rights): one person's profiles, rights and field rights.
import { permissionCatalogue, userRights, isUuid } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { orNotFound } from '@/server/admin-page';
import { pageContext, requirePageSession } from '@/server/session';
import { RightsEditor } from './rights-editor';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('system');
  return { title: `${t('rights')} · ELISAPART` };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, overview } = await requirePageSession();
  if (!isUuid(id)) notFound();
  const ctx = await pageContext(session);
  const view = await orNotFound(() => userRights(ctx, id));
  return (
    <RightsEditor
      view={JSON.parse(JSON.stringify(view))}
      catalogue={permissionCatalogue()}
      dataExport={!ctx.viewAs && (overview.permissions?.group ?? []).includes('admin.data_export_person')}
    />
  );
}
