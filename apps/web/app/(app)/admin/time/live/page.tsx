// ADM-07 Live-Status (/admin/time/live; build step 6, part 2; T-30, decision 2): who is in the house now and who
// missed a clock-in, for who sees the status details of the whole hotel. The hotel chosen in the top bar; with "All
// hotels" the first hotel where the board opens, `?hotel=` another one. The tab "Live-Status" of "Zeit & Abwesenheiten".
import { accessToPath, isUuid, liveBoardOf, syncBatchesToReview } from '@elisapart/core';
import type { Metadata } from 'next';
import { forbidden } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { TimeAdminTabs } from '@/components/time/time-admin-tabs';
import { orHidden } from '@/server/admin-page';
import { requirePage } from '@/server/pages';
import { timeAdminTabsFor } from '@/server/time-tabs';
import { LiveBoard } from './live-board';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('livestatus');
  return { title: `${t('title')} · ELISAPART` };
}

export default async function Page({ searchParams }: { searchParams: Promise<{ hotel?: string }> }) {
  const { hotel } = await searchParams;
  const { overview, ctx } = await requirePage();
  const active = overview.session.activeUnitId ?? null;
  // The hotels this page opens for, by the page list's own check (rule N-1).
  const hotels: string[] = [];
  for (const unitId of active ? [active] : ctx.grants.unitIds)
    if ((await accessToPath(ctx, '/admin/time/live', unitId)).access === 'ok') hotels.push(unitId);
  const unitId = isUuid(hotel) && hotels.includes(hotel) ? hotel : hotels[0];
  if (!unitId) forbidden();
  const view = await liveBoardOf(ctx, unitId);
  // Slice 4c-4 (T-43): the phones' synchronised offline presses, for who sees all the hotel's records.
  const review = await orHidden(() => syncBatchesToReview(ctx, unitId));
  const units = overview.units ?? [];
  const nameOf = (id: string) => units.find((unit) => unit.id === id)?.shortName ?? '';
  return (
    <LiveBoard
      view={JSON.parse(JSON.stringify(view))}
      hotelName={nameOf(unitId)}
      review={review ? JSON.parse(JSON.stringify(review)) : null}
      recordsHref={`/admin/time/records${hotels.length > 1 ? `?hotel=${unitId}` : ''}`}
      hotels={hotels.length > 1 ? hotels.map((id) => ({ id, name: nameOf(id) })) : []}
      tabs={<TimeAdminTabs shown={await timeAdminTabsFor(ctx, active)} current="/admin/time/live" />}
    />
  );
}
