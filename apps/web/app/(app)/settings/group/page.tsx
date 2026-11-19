// SA-22 Group structure (/settings/group): owners, group management, hotel directors, central areas.
import { groupStructure, permissionCatalogue } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { orNotFound } from '@/server/admin-page';
import { holdsGroupRight, pageContext, requirePageSession, SUPPORT_RIGHT } from '@/server/session';
import { GroupStructureView } from './group-structure';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: `${t('group-structure')} · ELISAPART` };
}

export default async function Page() {
  const { session, overview } = await requirePageSession();
  const ctx = await pageContext(session);
  const view = await orNotFound(() => groupStructure(ctx));
  return (
    <GroupStructureView
      view={JSON.parse(JSON.stringify(view))}
      catalogue={permissionCatalogue()}
      supportTab={holdsGroupRight(overview, SUPPORT_RIGHT)}
    />
  );
}
