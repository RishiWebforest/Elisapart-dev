// EMP-04 Zeit & Status (/time; build step 6, part 2; T-7, T-12, T-13, T-29): the person's open session, pauses on
// their own phone, home office where they are authorised, and their live status. A tab of "Dienstplan & Zeit".
import { myTime } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { TimeTabs } from '@/components/time/time-tabs';
import { requirePage } from '@/server/pages';
import { timeTabsFor } from '@/server/time-tabs';
import { MyTime } from './my-time';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: `${t('time-status')} · ELISAPART` };
}

export default async function Page() {
  const { overview, ctx } = await requirePage();
  const view = await myTime(ctx);
  const tabs = await timeTabsFor(ctx, overview.session.activeUnitId ?? null);
  return <MyTime view={JSON.parse(JSON.stringify(view))} tabs={<TimeTabs shown={tabs} current="/time" />} />;
}
