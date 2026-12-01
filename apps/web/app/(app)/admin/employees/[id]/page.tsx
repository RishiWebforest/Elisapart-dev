// ADM-20 Employee record (/admin/employees/[id]): master data, hotels, linked account and history; with
// `?tab=file` the personnel file (ADM-21).
import { getEmployee, isUuid, personnelFile } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { orNotFound } from '@/server/admin-page';
import { pageContext, requirePageSession } from '@/server/session';
import { EmployeeRecord } from './employee-record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('common');
  return { title: `${t('employees')} · ELISAPART` };
}

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string }> }) {
  const { id } = await params;
  const { tab } = await searchParams;
  if (!isUuid(id)) notFound();
  const { session, overview } = await requirePageSession();
  const ctx = await pageContext(session);
  const employee = await orNotFound(() => getEmployee(ctx, id));
  // ADM-21 (step 3, part 2): the personnel file as the record's second tab.
  const file = tab === 'file' ? await orNotFound(() => personnelFile(ctx, id)) : null;
  return (
    <EmployeeRecord
      employee={JSON.parse(JSON.stringify(employee))}
      units={overview.units ?? []}
      file={file ? JSON.parse(JSON.stringify(file)) : null}
    />
  );
}
