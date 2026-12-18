// DH-01 Department overview (/department, build step 5, part 3; decision 10): for a department head, their
// departments in the active hotel: today's and this week's published shifts, drafts waiting for comments, open
// confirmations of their people. Step 6, part 2 (T-31): today's people carry their live status, with the out-of-house
// note and return for the head's own departments (OQ-62). The lines come from EMP-08's read (`colleaguesOf`), which
// decides what the head may see; the roster module does not read the time module.
import { accessToPath, colleaguesOf, departmentOverview, type LiveRow } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { DepartmentTabs } from '@/components/department/department-tabs';
import { orNotFound } from '@/server/admin-page';
import { departmentTabsFor, headedUnitOf } from '@/server/department-tabs';
import { requirePage } from '@/server/pages';
import { DepartmentOverviewPage } from './department-overview';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: `${t('department')} · ELISAPART` };
}

export default async function Page() {
  const { overview, ctx } = await requirePage();
  const unitId = headedUnitOf(ctx, overview.session.activeUnitId);
  const unit = (overview.units ?? []).find((u) => u.id === unitId);
  const view = unitId ? await orNotFound(() => departmentOverview(ctx, unitId)) : null;
  // T-31: only where the head sees colleagues (the right and the time module's stage, as EMP-08), and only today's people.
  let live: LiveRow[] = [];
  if (view && unitId && (await accessToPath(ctx, '/time/colleagues', unitId)).access === 'ok') {
    const today = new Set(view.departments.flatMap((department) => department.today.map((shift) => shift.employeeId)));
    live = (await colleaguesOf(ctx, unitId)).rows.filter((row) => today.has(row.employeeId));
  }
  return (
    <DepartmentOverviewPage
      hotel={unit ? unit.shortName : null}
      view={view ? JSON.parse(JSON.stringify(view)) : null}
      live={JSON.parse(JSON.stringify(live))}
      tabs={<DepartmentTabs shown={await departmentTabsFor(ctx, unitId)} current="/department" />}
    />
  );
}
