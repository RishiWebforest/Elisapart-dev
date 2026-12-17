// "Zeit & Abwesenheiten" (/admin/time; build step 6, part 2, plan row 16): the menu entry opens the first of its tabs
// the reader may open in the hotel looked at: the live board (ADM-07), else the settings (ADM-18).
import { accessToPath } from '@elisapart/core';
import { redirect } from 'next/navigation';
import { requirePage } from '@/server/pages';

export default async function Page() {
  const { overview, ctx } = await requirePage();
  const active = overview.session.activeUnitId ?? null;
  const live = (await accessToPath(ctx, '/admin/time/live', active)).access === 'ok';
  redirect(live ? '/admin/time/live' : '/admin/time/settings');
}
