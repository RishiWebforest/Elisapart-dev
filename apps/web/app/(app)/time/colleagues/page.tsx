// EMP-08 Kollegen (/time/colleagues; build step 6, part 2; T-15, TIME-28, OQ-7): who is working right now in a hotel,
// grouped by live status. The hotel chosen in the top bar; with "All hotels" the person's first hotel where they see
// colleagues, and `?hotel=` another of them. A tab of "Dienstplan & Zeit".
import { accessToPath, colleaguesOf, isUuid } from '@elisapart/core';
import type { Metadata } from 'next';
import { forbidden } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { TimeTabs } from '@/components/time/time-tabs';
import { requirePage } from '@/server/pages';
import { timeTabsFor } from '@/server/time-tabs';
import { Colleagues } from './colleagues';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: `${t('time-colleagues')} · ELISAPART` };
}

export default async function Page({ searchParams }: { searchParams: Promise<{ hotel?: string }> }) {
  const { hotel } = await searchParams;
  const { overview, ctx } = await requirePage();
  const active = overview.session.activeUnitId ?? null;
  // The hotels this page opens for, by the page list's own check (rule N-1).
  const hotels: string[] = [];
  for (const unitId of active ? [active] : ctx.grants.unitIds)
    if ((await accessToPath(ctx, '/time/colleagues', unitId)).access === 'ok') hotels.push(unitId);
  const unitId = isUuid(hotel) && hotels.includes(hotel) ? hotel : hotels[0];
  if (!unitId) forbidden();
  const view = await colleaguesOf(ctx, unitId);
  const units = overview.units ?? [];
  const nameOf = (id: string) => units.find((unit) => unit.id === id)?.shortName ?? '';
  return (
    <Colleagues
      view={JSON.parse(JSON.stringify(view))}
      hotelName={nameOf(unitId)}
      hotels={hotels.length > 1 ? hotels.map((id) => ({ id, name: nameOf(id) })) : []}
      tabs={<TimeTabs shown={await timeTabsFor(ctx, active)} current="/time/colleagues" />}
    />
  );
}
