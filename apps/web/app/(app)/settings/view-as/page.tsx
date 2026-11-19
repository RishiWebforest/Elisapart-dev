// SA-14 View as user (/settings/view-as). While a view runs, the page shows it with what the person
// sees and the button to end it; otherwise the form to start one and the log.
import { activeView, endedView, RIGHTS_ROWS, seenRights, viewAsPage, type SessionOverview } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { orNotFound } from '@/server/admin-page';
import { pageContext, requirePageSession } from '@/server/session';
import { ViewAsActive, ViewAsStart } from './view-as';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: `${t('view-as-user')} · ELISAPART` };
}

/**
 * Is the row's area in use in that hotel? A module that is switched off is not part of what a person
 * sees. The shared areas and administration have no switch; employees and tasks are never off.
 */
function inUse(overview: SessionOverview, unitId: string, rowKey: string): boolean {
  const row = RIGHTS_ROWS.find((r) => r.key === rowKey);
  if (!row || rowKey === 'platform' || rowKey === 'admin') return true;
  return row.modules.some((module) => {
    const stage = overview.modules?.[unitId]?.[module];
    return stage ? stage !== 'OFF' : module === 'hr' || module === 'tasks';
  });
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { session, overview } = await requirePageSession();
  const running = await activeView(session);
  if (running) {
    // The person's context, limited to what the admin may see too: the same one every page uses now.
    const seen = seenRights(await pageContext(session)).map((unit) => ({
      unitId: unit.unitId,
      rows: unit.rows.filter((row) => inUse(overview, unit.unitId, row.rowKey)),
    }));
    return <ViewAsActive view={running} seen={JSON.parse(JSON.stringify(seen))} units={overview.units ?? []} />;
  }
  const ctx = await pageContext(session);
  const page = await orNotFound(() => viewAsPage(ctx));
  const endedId = (await searchParams).ended;
  const ended = typeof endedId === 'string' && /^[0-9a-f-]{36}$/i.test(endedId) ? await endedView(session, endedId) : null;
  return <ViewAsStart page={JSON.parse(JSON.stringify(page))} ended={ended} />;
}
