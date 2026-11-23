// ADM-19 Employees (/admin/employees): the employees of the active hotel (or of all the person's
// hotels), filtered by the address; the second tab holds the departments.
import { listDepartments, listEmployees, EMPLOYEE_STATUSES } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { orNotFound } from '@/server/admin-page';
import { pageContext, requirePageSession } from '@/server/session';
import { Departments } from './departments';
import { EmployeesList } from './employees-list';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('common');
  return { title: `${t('employees')} · ELISAPART` };
}

const uuid = (value: string | undefined) => (value && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined);

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const one = (name: string) => (typeof raw[name] === 'string' ? raw[name] : undefined);
  const { session, overview } = await requirePageSession();
  const ctx = await pageContext(session);
  const units = overview.units ?? [];
  // One hotel only: that one, whatever the switcher says. Several: the active one, or all.
  const unit = units.length === 1 ? units[0] : units.find((u) => u.id === overview.session.activeUnitId);
  const hotel = unit ? { id: unit.id, shortName: unit.shortName } : null;
  if (one('tab') === 'departments') {
    const list = await orNotFound(() => listDepartments(ctx, hotel?.id ?? null));
    return <Departments list={JSON.parse(JSON.stringify(list))} hotel={hotel} />;
  }
  const query = {
    departmentId: uuid(one('departmentId')),
    status: EMPLOYEE_STATUSES.find((s) => s === one('status')),
    showDeactivated: one('showDeactivated') === 'true',
    q: one('q')?.slice(0, 100),
    page: Math.max(1, Number.parseInt(one('page') ?? '1', 10) || 1),
    limit: 25,
  };
  const list = await orNotFound(() => listEmployees(ctx, { ...query, unitId: hotel?.id ?? null }));
  return <EmployeesList list={JSON.parse(JSON.stringify(list))} query={query} hotel={hotel} units={units} />;
}
