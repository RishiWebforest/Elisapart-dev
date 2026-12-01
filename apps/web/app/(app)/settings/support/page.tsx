// SA-25 Support access (/settings/support): running access, history, and granting.
import { supportAccess } from '@elisapart/core';
import type { Metadata } from 'next';
import { requirePage } from '@/server/pages';
import { getTranslations } from 'next-intl/server';
import { orNotFound } from '@/server/admin-page';

import { SupportAccess } from './support-access';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: `${t('support-access')} · ELISAPART` };
}

export default async function Page() {
  // Review 05 fixes (rule N-1): the page guard, as on the pages of the menu.
  const { ctx } = await requirePage();
  const view = await orNotFound(() => supportAccess(ctx));
  return <SupportAccess view={JSON.parse(JSON.stringify(view))} />;
}
