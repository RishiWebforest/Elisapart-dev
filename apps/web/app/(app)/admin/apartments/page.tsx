// ADM-59 Apartments & areas (/admin/apartments, build step 4): the apartments and general areas of the
// active hotel, with their notes and who is responsible. Central has none; with several hotels, one is chosen.
import { listLocations } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { orNotFound } from '@/server/admin-page';
import { requirePage } from '@/server/pages';
import { ApartmentsPage } from './apartments-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: `${t('apartments')} · ELISAPART` };
}

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string; inactive?: string }> }) {
  const { tab, inactive } = await searchParams;
  const { overview, ctx } = await requirePage();
  const units = (overview.units ?? []).filter((unit) => unit.type === 'HOTEL');
  // One hotel only: that one. Several: the active one; without one, the page asks to choose.
  const unit = units.length === 1 ? units[0] : units.find((u) => u.id === overview.session.activeUnitId);
  const kind = tab === 'areas' ? 'AREA' : 'APARTMENT';
  const list = unit ? await orNotFound(() => listLocations(ctx, { unitId: unit.id, kind, showInactive: inactive === '1' })) : null;
  return (
    <ApartmentsPage
      hotel={unit ? { id: unit.id, shortName: unit.shortName } : null}
      kind={kind}
      showInactive={inactive === '1'}
      list={list ? JSON.parse(JSON.stringify(list)) : null}
    />
  );
}
