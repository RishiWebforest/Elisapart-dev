// ADM-19 Employees (/admin/employees): the employees of the active hotel (or of all the person's
// hotels), filtered by the address; the second tab holds the departments.
import { EMPLOYEE_SORTS, EMPLOYEE_STATUSES, isUuid, listDepartments, listEmployees } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { pagingOf, sortParam } from '@/lib/paging';
import { orNotFound } from '@/server/admin-page';
import { requirePage } from '@/server/pages';
import { columnsParam, pageView } from '@/server/views';
import { Departments } from './departments';
import { EmployeesList } from './employees-list';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('common');
  return { title: `${t('employees')} · ELISAPART` };
}

const uuid = (value: string | undefined) => (isUuid(value) ? value : undefined);

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const one = (name: string) => (typeof raw[name] === 'string' ? raw[name] : undefined);
  const { overview, ctx } = await requirePage();
  const units = overview.units ?? [];
  // One hotel only: that one, whatever the switcher says. Several: the active one, or all.
  const unit = units.length === 1 ? units[0] : units.find((u) => u.id === overview.session.activeUnitId);
  const hotel = unit ? { id: unit.id, shortName: unit.shortName } : null;
  if (one('tab') === 'departments') {
    const list = await orNotFound(() => listDepartments(ctx, hotel?.id ?? null));
    return <Departments list={JSON.parse(JSON.stringify(list))} hotel={hotel} />;
  }
  // A saved view (slice 2f, SV-4): the address, else the view the list opens with.
  const shown = await pageView(ctx, 'employees', raw, hotel?.id ?? null);
  const fromView = shown.one;
  const query = {
    departmentId: uuid(fromView('departmentId')),
    workingTimeModelId: uuid(fromView('workingTimeModelId')),
    status: EMPLOYEE_STATUSES.find((s) => s === fromView('status')),
    showDeactivated: fromView('showDeactivated') === 'true',
    q: fromView('q')?.slice(0, 100),
    sort: sortParam(fromView('sort'), EMPLOYEE_SORTS),
    // V-12 (review 04, F-24): the rows per page of the saved view too, as the other lists do.
    ...pagingOf(fromView),
  };
  const list = await orNotFound(() => listEmployees(ctx, { ...query, unitId: hotel?.id ?? null }));
  return (
    <EmployeesList
      list={JSON.parse(JSON.stringify(list))}
      query={{ ...query, view: shown.view?.id, columns: shown.columns ? columnsParam(shown.columns) : undefined }}
      hotel={hotel}
      units={units}
      columns={shown.columns}
    />
  );
}
