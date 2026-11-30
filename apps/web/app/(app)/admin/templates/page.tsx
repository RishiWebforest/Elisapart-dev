// SA-09 Templates for one hotel (/admin/templates; slice 2e part 1): a tab of "Hotel settings". The
// central templates and the hotel's own; adjustable central ones can be copied as the hotel's own. One
// hotel at a time: the one chosen in the top bar, or the first the person keeps templates for.
import { listTemplates, TEMPLATE_KINDS } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { TemplatesPage } from '@/components/templates/templates-page';
import { pagingOf } from '@/lib/paging';
import { orNotFound } from '@/server/admin-page';
import { requirePage } from '@/server/pages';

const LOCAL_RIGHT = 'admin.templates_local';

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
  const hotel = unit ? { id: unit.id, shortName: unit.shortName } : null;
  const query = {
    kind: TEMPLATE_KINDS.find((kind) => kind === one('kind')),
    unit: hotel?.id,
    q: one('q')?.slice(0, 100),
    status: one('status') === 'inactive' ? ('inactive' as const) : undefined,
    ...pagingOf(one),
  };
  const list = await orNotFound(() => listTemplates(ctx, query));
  return (
    <TemplatesPage
      mode="local"
      list={JSON.parse(JSON.stringify(list))}
      query={{ ...query, unit: undefined }}
      hotel={hotel}
      units={[]}
      importTab={Object.values(overview.permissions ?? {}).some((keys) => keys.includes('admin.data_import'))}
    />
  );
}
