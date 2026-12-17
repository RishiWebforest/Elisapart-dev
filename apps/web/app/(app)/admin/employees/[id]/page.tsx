// ADM-20 Employee record (/admin/employees/[id]): master data, hotels, linked account and history; with
// `?tab=file` the personnel file (ADM-21).
import { getEmployee, isUuid, offboardingOf, onboardingOf, personnelFile, pinCardOf, representationOf } from '@elisapart/core';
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
  // ADM-22, ADM-23 (step 3, part 3).
  const onboarding = tab === 'onboarding' ? await orNotFound(() => onboardingOf(ctx, id)) : null;
  const offboarding = tab === 'offboarding' ? await orNotFound(() => offboardingOf(ctx, id)) : null;
  const representation = tab === 'representation' ? await orNotFound(() => representationOf(ctx, id)) : null;
  // Build step 6 (T-3): the clock-in PIN card on the data tab, for who gives PINs in a hotel of the person.
  const pin = tab ? null : await pinCardOf(ctx, id);
  return (
    <EmployeeRecord
      employee={JSON.parse(JSON.stringify(employee))}
      units={overview.units ?? []}
      file={file ? JSON.parse(JSON.stringify(file)) : null}
      onboarding={onboarding ? JSON.parse(JSON.stringify(onboarding)) : null}
      offboarding={offboarding ? JSON.parse(JSON.stringify(offboarding)) : null}
      representation={representation ? JSON.parse(JSON.stringify(representation)) : null}
      pin={pin ? JSON.parse(JSON.stringify(pin)) : null}
    />
  );
}
