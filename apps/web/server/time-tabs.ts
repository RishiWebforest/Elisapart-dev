// Which tabs of "Dienstplan & Zeit" a person sees (step 6, part 2): the same check that opens each page (rule N-1),
// for the hotel they look at.
import { accessToPath, type AuthContext } from '@elisapart/core';
import type { TimeTabsShown } from '@/components/time/time-tabs';

export async function timeTabsFor(ctx: AuthContext, activeUnitId: string | null): Promise<TimeTabsShown> {
  const opens = async (path: string) => (await accessToPath(ctx, path, activeUnitId)).access === 'ok';
  return { roster: await opens('/roster'), status: await opens('/time'), colleagues: await opens('/time/colleagues') };
}
