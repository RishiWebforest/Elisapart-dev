// SA-09 Templates, central (/settings/templates; slice 2e part 1): a tab of "Master data". Filters,
// status and page live in the address.
import { listTemplates, TEMPLATE_KINDS } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { TemplatesPage } from '@/components/templates/templates-page';
import { pagingOf } from '@/lib/paging';
import { orNotFound } from '@/server/admin-page';
import { requirePage } from '@/server/pages';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('templates');
  return { title: `${t('title')} · ELISAPART` };
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const one = (name: string) => (typeof raw[name] === 'string' ? raw[name] : undefined);
  const { ctx, overview } = await requirePage();
  const query = {
    kind: TEMPLATE_KINDS.find((kind) => kind === one('kind')),
    unit: one('unit')?.slice(0, 64),
    q: one('q')?.slice(0, 100),
    status: one('status') === 'inactive' ? ('inactive' as const) : undefined,
    ...pagingOf(one),
  };
  const list = await orNotFound(() => listTemplates(ctx, query));
  const units = (overview.units ?? []).filter((unit) => unit.type === 'HOTEL').map((unit) => ({ id: unit.id, shortName: unit.shortName }));
  return (
    <TemplatesPage
      mode="central"
      list={JSON.parse(JSON.stringify(list))}
      query={query}
      hotel={null}
      units={units}
      languagesTab={Boolean((overview.permissions?.group ?? []).includes('admin.settings_central'))}
    />
  );
}
