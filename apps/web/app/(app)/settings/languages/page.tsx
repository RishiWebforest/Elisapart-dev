// SA-23 Languages (/settings/languages, slice 2g part 1; LG-1 to LG-6): a tab of "Master data".
import { listLanguages } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { shippedCoverage } from '@/i18n/languages';
import { orNotFound } from '@/server/admin-page';
import { requirePage } from '@/server/pages';
import { LanguagesPage } from './languages-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('languages');
  return { title: `${t('title')} · ELISAPART` };
}

export default async function Page() {
  const { ctx, overview } = await requirePage();
  const languages = await orNotFound(async () => listLanguages(ctx, await shippedCoverage()));
  const group = overview.permissions?.group ?? [];
  return (
    <LanguagesPage
      languages={JSON.parse(JSON.stringify(languages))}
      tabs={{ masterData: group.includes('admin.master_data_central'), templates: group.includes('admin.templates_central') }}
      viewing={Boolean(ctx.viewAs)}
    />
  );
}
