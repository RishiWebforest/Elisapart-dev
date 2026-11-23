// ADM-20 Employee record (/admin/employees/[id]): master data, hotels, linked account and history.
import { getEmployee } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { orNotFound } from '@/server/admin-page';
import { pageContext, requirePageSession } from '@/server/session';
import { EmployeeRecord } from './employee-record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('common');
  return { title: `${t('master-data')} · ELISAPART` };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const { session, overview } = await requirePageSession();
  const ctx = await pageContext(session);
  const employee = await orNotFound(() => getEmployee(ctx, id));
  return <EmployeeRecord employee={JSON.parse(JSON.stringify(employee))} units={overview.units ?? []} />;
}
