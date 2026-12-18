// ADM-09 Zeitkorrekturen (/admin/time/corrections; build step 6, part 3, T-40): the hotel's corrections for who decides
// for the whole hotel, the tab "Korrekturen" of "Zeit & Abwesenheiten". The hotel chosen in the top bar; with "All
// hotels" the first hotel where the page opens, `?hotel=` another one. `?state=`, `?month=`, `?person=`, `?automatic=1`.
import { accessToPath, correctionsOf, isUuid } from '@elisapart/core';
import type { Metadata } from 'next';
import { forbidden } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { TimeAdminTabs } from '@/components/time/time-admin-tabs';
import { todayInBerlin } from '@/lib/format';
import { requirePage } from '@/server/pages';
import { timeAdminTabsFor } from '@/server/time-tabs';
import { CorrectionsBoard } from './corrections-board';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: `${t('time-corrections-admin')} · ELISAPART` };
}

const one = (value: string | string[] | undefined) => (typeof value === 'string' ? value : undefined);
const STATES = ['OPEN', 'DECIDED', 'WITHDRAWN'] as const;

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const { overview, ctx } = await requirePage();
  const active = overview.session.activeUnitId ?? null;
  const hotels: string[] = [];
  for (const unitId of active ? [active] : ctx.grants.unitIds)
    if ((await accessToPath(ctx, '/admin/time/corrections', unitId)).access === 'ok') hotels.push(unitId);
  const hotel = one(raw.hotel);
  const unitId = isUuid(hotel) && hotels.includes(hotel) ? hotel : hotels[0];
  if (!unitId) forbidden();
  const thisMonth = todayInBerlin().slice(0, 7);
  const asked = one(raw.month);
  const month = asked && /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) && asked <= thisMonth ? asked : thisMonth;
  const state = STATES.find((s) => s === raw.state) ?? 'OPEN';
  const person = one(raw.person);
  const view = await correctionsOf(ctx, unitId, month, {
    state,
    employeeId: isUuid(person) ? person : undefined,
    automaticOnly: raw.automatic === '1',
  });
  const units = overview.units ?? [];
  const nameOf = (id: string) => units.find((unit) => unit.id === id)?.shortName ?? '';
  return (
    <CorrectionsBoard
      view={JSON.parse(JSON.stringify(view))}
      state={state}
      thisMonth={thisMonth}
      person={isUuid(person) ? person : null}
      automaticOnly={raw.automatic === '1'}
      hotelName={nameOf(unitId)}
      hotels={hotels.length > 1 ? hotels.map((id) => ({ id, name: nameOf(id) })) : []}
      tabs={<TimeAdminTabs shown={await timeAdminTabsFor(ctx, active)} current="/admin/time/corrections" />}
    />
  );
}
