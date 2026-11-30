// SA-08 Central master data (/settings/master-data): the values of the governed lists for all hotels,
// with the hotels' local additions that wait for a review. Filters, order and page live in the address.
import { listMasterLists, listMasterValues, MASTER_VALUE_SORTS, MASTER_VALUE_STATUSES } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MasterData } from '@/components/masterdata/master-data';
import { pagingOf, sortParam } from '@/lib/paging';
import { orNotFound } from '@/server/admin-page';
import { requirePage } from '@/server/pages';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: `${t('master-data')} · ELISAPART` };
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const one = (name: string) => (typeof raw[name] === 'string' ? raw[name] : undefined);
  const { ctx, overview } = await requirePage();
  const lists = await orNotFound(() => listMasterLists(ctx));
  const generic = lists.lists.filter((list) => list.storage === 'GENERIC');
  const list = generic.find((entry) => entry.key === one('list'))?.key ?? generic[0]?.key ?? null;
  const query = {
    status: MASTER_VALUE_STATUSES.find((status) => status === one('status')),
    q: one('q')?.slice(0, 100),
    sort: sortParam(one('sort'), MASTER_VALUE_SORTS),
    ...pagingOf(one),
  };
  const values = list ? await orNotFound(() => listMasterValues(ctx, list, query)) : null;
  return (
    <MasterData
      mode="central"
      lists={JSON.parse(JSON.stringify(lists))}
      values={JSON.parse(JSON.stringify(values))}
      query={{ ...query, list }}
      hotel={null}
      templatesTab={Boolean((overview.permissions?.group ?? []).includes('admin.templates_central'))}
      languagesTab={Boolean((overview.permissions?.group ?? []).includes('admin.settings_central'))}
    />
  );
}
