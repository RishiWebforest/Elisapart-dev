// ADM-08 Zeiterfassung (/admin/time/records; build step 6, part 3, T-38): the hotel's month for who sees all its
// records, the tab "Zeiterfassung" of "Zeit & Abwesenheiten". The hotel chosen in the top bar; with "All hotels" the
// first hotel where the page opens, `?hotel=` another one. `?month=`, `?person=`, `?notes=1` are the filters.
import { accessToPath, isUuid, recordsOf, syncBatchesToReview } from '@elisapart/core';
import type { Metadata } from 'next';
import { forbidden } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { TimeAdminTabs } from '@/components/time/time-admin-tabs';
import { todayInBerlin } from '@/lib/format';
import { orHidden } from '@/server/admin-page';
import { requirePage } from '@/server/pages';
import { timeAdminTabsFor } from '@/server/time-tabs';
import { RecordsBoard } from './records-board';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: `${t('time-records-admin')} · ELISAPART` };
}

const one = (value: string | string[] | undefined) => (typeof value === 'string' ? value : undefined);

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const { overview, ctx } = await requirePage();
  const active = overview.session.activeUnitId ?? null;
  const hotels: string[] = [];
  for (const unitId of active ? [active] : ctx.grants.unitIds)
    if ((await accessToPath(ctx, '/admin/time/records', unitId)).access === 'ok') hotels.push(unitId);
  const hotel = one(raw.hotel);
  const unitId = isUuid(hotel) && hotels.includes(hotel) ? hotel : hotels[0];
  if (!unitId) forbidden();
  const thisMonth = todayInBerlin().slice(0, 7);
  const asked = one(raw.month);
  const month = asked && /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) && asked <= thisMonth ? asked : thisMonth;
  const person = one(raw.person);
  const view = await recordsOf(ctx, unitId, month, {
    employeeId: isUuid(person) ? person : undefined,
    notesOnly: raw.notes === '1',
  });
  // Slice 4c-4 (T-43): the phones' synchronised offline presses not looked at yet.
  const review = await orHidden(() => syncBatchesToReview(ctx, unitId));
  const units = overview.units ?? [];
  const nameOf = (id: string) => units.find((unit) => unit.id === id)?.shortName ?? '';
  return (
    <RecordsBoard
      view={JSON.parse(JSON.stringify(view))}
      thisMonth={thisMonth}
      person={isUuid(person) ? person : null}
      notesOnly={raw.notes === '1'}
      hotelName={nameOf(unitId)}
      review={review ? JSON.parse(JSON.stringify(review)) : null}
      hotels={hotels.length > 1 ? hotels.map((id) => ({ id, name: nameOf(id) })) : []}
      tabs={<TimeAdminTabs shown={await timeAdminTabsFor(ctx, active)} current="/admin/time/records" />}
    />
  );
}
