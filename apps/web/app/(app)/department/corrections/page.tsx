// DH-04 Korrekturen der Abteilung (/department/corrections; build step 6, part 3, T-40): the corrections of the
// departments a head decides for, the tab "Korrekturen" of "Abteilung". The hotel as on DH-01; `?month=` the month of
// the decided ones.
import { departmentCorrections } from '@elisapart/core';
import type { Metadata } from 'next';
import { forbidden } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { DepartmentTabs } from '@/components/department/department-tabs';
import { todayInBerlin } from '@/lib/format';
import { requirePage } from '@/server/pages';
import { departmentTabsFor, headedUnitOf } from '@/server/department-tabs';
import { DepartmentQueue } from './department-queue';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('decide');
  return { title: `${t('department-title')} · ELISAPART` };
}

export default async function Page({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const { month: asked } = await searchParams;
  const { overview, ctx } = await requirePage();
  const unitId = headedUnitOf(ctx, overview.session.activeUnitId, 'time.correction_decide');
  if (!unitId) forbidden();
  const thisMonth = todayInBerlin().slice(0, 7);
  const month = asked && /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) && asked <= thisMonth ? asked : thisMonth;
  const view = await departmentCorrections(ctx, unitId, month);
  const unit = (overview.units ?? []).find((u) => u.id === unitId);
  return (
    <DepartmentQueue
      view={JSON.parse(JSON.stringify(view))}
      hotel={unit?.shortName ?? ''}
      thisMonth={thisMonth}
      tabs={<DepartmentTabs shown={await departmentTabsFor(ctx, unitId)} current="/department/corrections" />}
    />
  );
}
