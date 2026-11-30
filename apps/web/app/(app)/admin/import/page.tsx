// ADM-80 Data import (/admin/import, slice 2g part 3; IM-1 to IM-7, decisions D-8, D-9): a tab of "Hotel
// settings". The first import: central list values from a CSV file.
import { listImports, MASTER_LISTS } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { pagingOf } from '@/lib/paging';
import { orNotFound } from '@/server/admin-page';
import { requirePage } from '@/server/pages';
import { ImportPage } from './import-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('imports');
  return { title: `${t('title')} · ELISAPART` };
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const one = (name: string) => (typeof raw[name] === 'string' ? raw[name] : undefined);
  const { ctx, overview } = await requirePage();
  const imports = await orNotFound(() => listImports(ctx, pagingOf(one)));
  const permissions = overview.permissions ?? {};
  const anyUnit = (key: string) => Object.entries(permissions).some(([unit, keys]) => unit !== 'group' && keys.includes(key));
  return (
    <ImportPage
      imports={JSON.parse(JSON.stringify(imports))}
      lists={MASTER_LISTS.filter((list) => list.storage === 'GENERIC').map((list) => ({ key: list.key, label: list.label }))}
      tabs={{ masterData: anyUnit('admin.master_data_local'), templates: anyUnit('admin.templates_local') }}
      viewing={Boolean(ctx.viewAs)}
    />
  );
}
