// EMP-05 Meine Zeiten (/time/records; build step 6, part 3, T-37): the person's month, a tab of "Dienstplan & Zeit".
import { myRecords } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { TimeTabs } from '@/components/time/time-tabs';
import { todayInBerlin } from '@/lib/format';
import { requirePage } from '@/server/pages';
import { timeTabsFor } from '@/server/time-tabs';
import { MyRecords } from './my-records';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: `${t('time-records')} · ELISAPART` };
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const { overview, ctx } = await requirePage();
  const thisMonth = todayInBerlin().slice(0, 7);
  const month = typeof raw.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(raw.month) ? raw.month : thisMonth;
  const view = await myRecords(ctx, month);
  const tabs = await timeTabsFor(ctx, overview.session.activeUnitId ?? null);
  return (
    <MyRecords view={JSON.parse(JSON.stringify(view))} today={todayInBerlin()} tabs={<TimeTabs shown={tabs} current="/time/records" />} />
  );
}
