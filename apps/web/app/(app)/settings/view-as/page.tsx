// SA-14 View as user (/settings/view-as). While a view runs, the page shows it with what the person
// sees and the button to end it; otherwise the form to start one and the log.
import { activeView, endedView, seenRights, viewAsPage } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { orNotFound } from '@/server/admin-page';
import { pageContext, requirePageSession } from '@/server/session';
import { ViewAsActive, ViewAsStart } from './view-as';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: `${t('view-as-user')} · ELISAPART` };
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { session, overview } = await requirePageSession();
  const running = await activeView(session);
  if (running) {
    // The person's context, limited to what the admin may see too: the same one every page uses now.
    const seen = seenRights(await pageContext(session));
    return <ViewAsActive view={running} seen={JSON.parse(JSON.stringify(seen))} units={overview.units ?? []} />;
  }
  const ctx = await pageContext(session);
  const page = await orNotFound(() => viewAsPage(ctx));
  const endedId = (await searchParams).ended;
  const ended = typeof endedId === 'string' && /^[0-9a-f-]{36}$/i.test(endedId) ? await endedView(session, endedId) : null;
  return <ViewAsStart page={JSON.parse(JSON.stringify(page))} ended={ended} />;
}
