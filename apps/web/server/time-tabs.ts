// Which tabs of "Dienstplan & Zeit" and of "Zeit & Abwesenheiten" a person sees (step 6, part 2): the same check that
// opens each page (rule N-1), for the hotel they look at.
import { accessToPath, type AuthContext } from '@elisapart/core';
import type { TimeAdminTabsShown } from '@/components/time/time-admin-tabs';
import type { TimeTabsShown } from '@/components/time/time-tabs';

const opensIn = (ctx: AuthContext, activeUnitId: string | null) => async (path: string) =>
  (await accessToPath(ctx, path, activeUnitId)).access === 'ok';

export async function timeTabsFor(ctx: AuthContext, activeUnitId: string | null): Promise<TimeTabsShown> {
  const opens = opensIn(ctx, activeUnitId);
  return {
    roster: await opens('/roster'),
    status: await opens('/time'),
    records: await opens('/time/records'),
    colleagues: await opens('/time/colleagues'),
  };
}

/** "Zeit & Abwesenheiten": Live-Status (ADM-07) and Einstellungen (ADM-18); the records' tabs join with part 3. */
export async function timeAdminTabsFor(ctx: AuthContext, activeUnitId: string | null): Promise<TimeAdminTabsShown> {
  const opens = opensIn(ctx, activeUnitId);
  return {
    live: await opens('/admin/time/live'),
    records: await opens('/admin/time/records'),
    corrections: await opens('/admin/time/corrections'),
    settings: await opens('/admin/time/settings'),
  };
}
