// SA-06 Roles & profiles (/settings/roles): the standard profiles and the custom roles.
import { listRoles, permissionCatalogue } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { orNotFound } from '@/server/admin-page';
import { holdsGroupRight, pageContext, requirePageSession, SUPPORT_RIGHT } from '@/server/session';
import { RolesList } from './roles-list';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: `${t('roles-profiles')} · ELISAPART` };
}

export default async function Page() {
  const { session, overview } = await requirePageSession();
  const ctx = await pageContext(session);
  const list = await orNotFound(() => listRoles(ctx));
  return (
    <RolesList
      list={JSON.parse(JSON.stringify(list))}
      catalogue={permissionCatalogue()}
      supportTab={holdsGroupRight(overview, SUPPORT_RIGHT)}
    />
  );
}
