// SA-20 Time & absence (/settings/time; build step 6, part 4, slice 4c-2; T-48, D-10): the central roster and time
// tracking standards for all hotels, for who holds time.standards_central; changed by who holds
// admin.settings_central. The first tab of "Rules". "Vacation & illness" and "Day account" come with step 7.
import { timeStandards } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { orNotFound } from '@/server/admin-page';
import { requirePage } from '@/server/pages';
import { holdsGroupRight } from '@/server/session';
import { TimeStandardsPage } from './time-standards-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('standards');
  return { title: `${t('title')} · ELISAPART` };
}

export default async function Page() {
  const { ctx, overview } = await requirePage();
  const standards = await orNotFound(() => timeStandards(ctx));
  return (
    <TimeStandardsPage standards={JSON.parse(JSON.stringify(standards))} retention={holdsGroupRight(overview, 'admin.retention_manage')} />
  );
}
