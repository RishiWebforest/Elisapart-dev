// SA-15 Retention (/settings/retention, slice 2f part 3): periods per category, holds, the records whose
// period has ended. A tab next to the notification rules.
import { privacyContact, retentionDue, retentionOverview } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { pagingOf } from '@/lib/paging';
import { orNotFound } from '@/server/admin-page';
import { requirePage } from '@/server/pages';
import { RetentionPage } from './retention-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('retention');
  return { title: `${t('title')} · ELISAPART` };
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const one = (name: string) => (typeof raw[name] === 'string' ? raw[name] : undefined);
  const { ctx, overview: shell } = await requirePage();
  const overview = await orNotFound(() => retentionOverview(ctx));
  const state = ['DUE', 'ON_HOLD', 'KEPT'].find((value) => value === one('state')) ?? null;
  const due = await orNotFound(() => retentionDue(ctx, { state, ...pagingOf(one) }));
  return (
    <RetentionPage
      overview={JSON.parse(JSON.stringify(overview))}
      due={JSON.parse(JSON.stringify(due))}
      state={state}
      viewing={Boolean(ctx.viewAs)}
      time={(shell.permissions?.group ?? []).includes('time.standards_central')}
      contact={(shell.permissions?.group ?? []).includes('admin.settings_central') ? await privacyContact(ctx) : null}
    />
  );
}
