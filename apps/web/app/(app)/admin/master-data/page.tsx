// ADM-79 Local master data (/admin/master-data), the first part of "Hotel settings": the central values
// a hotel works with, and the values it added for itself. One hotel at a time: the one chosen in the
// top bar, or the first one the person manages when "All hotels" is chosen.
import { listMasterLists, listMasterValues, MASTER_VALUE_SORTS, MASTER_VALUE_STATUSES } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MasterData } from '@/components/masterdata/master-data';
import { pagingOf, sortParam } from '@/lib/paging';
import { orNotFound } from '@/server/admin-page';
import { requirePage } from '@/server/pages';

const LOCAL_RIGHT = 'admin.master_data_local';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: `${t('hotel-settings')} · ELISAPART` };
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const one = (name: string) => (typeof raw[name] === 'string' ? raw[name] : undefined);
  const { ctx, overview } = await requirePage();
  const managed = (overview.units ?? []).filter(
    (unit) => unit.type === 'HOTEL' && (overview.permissions?.[unit.id] ?? []).includes(LOCAL_RIGHT),
  );
  const unit = managed.find((entry) => entry.id === overview.session.activeUnitId) ?? managed[0];
  // The guard let the person in, so they manage at least one hotel; without one there is nothing to show.
  const hotel = unit ? { id: unit.id, shortName: unit.shortName } : null;
  const lists = await orNotFound(() => listMasterLists(ctx, hotel?.id ?? null));
  const generic = lists.lists.filter((list) => list.storage === 'GENERIC');
  const list = generic.find((entry) => entry.key === one('list'))?.key ?? generic[0]?.key ?? null;
  const query = {
    status: MASTER_VALUE_STATUSES.find((status) => status === one('status')),
    q: one('q')?.slice(0, 100),
    sort: sortParam(one('sort'), MASTER_VALUE_SORTS),
    ...pagingOf(one),
  };
  const values = list && hotel ? await orNotFound(() => listMasterValues(ctx, list, { ...query, unitId: hotel.id })) : null;
  return (
    <MasterData
      mode="local"
      lists={JSON.parse(JSON.stringify(lists))}
      values={JSON.parse(JSON.stringify(values))}
      query={{ ...query, list }}
      hotel={hotel}
      templatesTab={Boolean(hotel && (overview.permissions?.[hotel.id] ?? []).includes('admin.templates_local'))}
      importTab={Object.values(overview.permissions ?? {}).some((keys) => keys.includes('admin.data_import'))}
    />
  );
}
