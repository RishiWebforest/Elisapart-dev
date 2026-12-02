// ADM-06 Roster confirmations (/admin/roster/acknowledgments, build step 5, part 2; R-11, R-12): a week's changes
// that needed confirmation, with their state. `?week=` names a day of the week, `?filter=` narrows the list.
import { berlinDate, mondayOf, rosterAcknowledgments, type AcknowledgmentFilter } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { orNotFound } from '@/server/admin-page';
import { requirePage } from '@/server/pages';
import { AcknowledgmentsPage } from './acknowledgments-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('rosteracks');
  return { title: `${t('title')} · ELISAPART` };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const FILTERS: readonly AcknowledgmentFilter[] = ['all', 'open', 'expired', 'confirmed'];

export default async function Page({ searchParams }: { searchParams: Promise<{ week?: string; filter?: string }> }) {
  const { week, filter } = await searchParams;
  const { overview, ctx } = await requirePage();
  const units = (overview.units ?? []).filter((unit) => unit.type === 'HOTEL');
  const unit = units.length === 1 ? units[0] : units.find((u) => u.id === overview.session.activeUnitId);
  const today = berlinDate(new Date());
  const asked = week && DAY.test(week) && !Number.isNaN(Date.parse(`${week}T00:00:00Z`)) ? week : today;
  const chosen = FILTERS.find((f) => f === filter) ?? 'all';
  const view = unit ? await orNotFound(() => rosterAcknowledgments(ctx, unit.id, mondayOf(asked), chosen)) : null;
  return (
    <AcknowledgmentsPage
      hotel={unit ? { id: unit.id, shortName: unit.shortName } : null}
      view={view ? JSON.parse(JSON.stringify(view)) : null}
      thisWeek={mondayOf(today)}
      filter={chosen}
    />
  );
}
