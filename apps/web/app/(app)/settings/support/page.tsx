// SA-25 Support access (/settings/support): running access, history, and granting.
import { supportAccess } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { orNotFound } from '@/server/admin-page';
import { pageContext, requirePageSession } from '@/server/session';
import { SupportAccess } from './support-access';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: `${t('support-access')} · ELISAPART` };
}

export default async function Page() {
  const { session } = await requirePageSession();
  const ctx = await pageContext(session);
  const view = await orNotFound(() => supportAccess(ctx));
  return <SupportAccess view={JSON.parse(JSON.stringify(view))} />;
}
