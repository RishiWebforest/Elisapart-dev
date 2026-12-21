// The noticeboard print (/admin/roster/print, build step 5, part 3; R-18, TIME-12, decision 7): the latest published
// week of the active hotel, or one department, on A4 landscape; the browser prints it or saves it as PDF.
import { berlinDate, isUuid, mondayOf, rosterHolidays, rosterPrint } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { orNotFound } from '@/server/admin-page';
import { requirePage } from '@/server/pages';
import { PrintView } from './print-view';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('rosterprint');
  return { title: `${t('title')} · ELISAPART` };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export default async function Page({ searchParams }: { searchParams: Promise<{ week?: string; department?: string }> }) {
  const { week, department } = await searchParams;
  const { overview, ctx } = await requirePage();
  const units = (overview.units ?? []).filter((unit) => unit.type === 'HOTEL');
  const unit = units.length === 1 ? units[0] : units.find((u) => u.id === overview.session.activeUnitId);
  const asked = week && DAY.test(week) && !Number.isNaN(Date.parse(`${week}T00:00:00Z`)) ? week : berlinDate(new Date());
  const view = unit ? await orNotFound(() => rosterPrint(ctx, unit.id, mondayOf(asked), isUuid(department) ? department : null)) : null;
  const holidays =
    unit && view
      ? ((await rosterHolidays(ctx, [unit.id], view.days[0] ?? view.weekStart, view.days.at(-1) ?? view.weekStart))[unit.id] ?? [])
      : [];
  return <PrintView view={view ? JSON.parse(JSON.stringify(view)) : null} holidays={holidays} />;
}
