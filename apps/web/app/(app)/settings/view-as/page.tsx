// SA-14 View as user (/settings/view-as). While a view runs, the page shows it with what the person
// sees and the button to end it; otherwise the form to start one and the log.
import { accessToPath, activeView, endedView, RIGHTS_ROWS, seenRights, viewAsPage, type SessionOverview, isUuid } from '@elisapart/core';
import type { Metadata } from 'next';
import { forbidden } from 'next/navigation';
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
  const { session, overview, path } = await requirePageSession();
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
  // Review 05 fixes (rule N-1): the page guard when no view runs (a running view keeps the page open, to end it).
  if ((await accessToPath(ctx, path, overview.session.activeUnitId ?? null)).access !== 'ok') forbidden();
  const page = await orNotFound(() => viewAsPage(ctx));
  const endedId = (await searchParams).ended;
  const ended = isUuid(endedId) ? await endedView(session, endedId) : null;
  return <ViewAsStart page={JSON.parse(JSON.stringify(page))} ended={ended} />;
}
