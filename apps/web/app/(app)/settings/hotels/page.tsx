// SA-01 Hotels & Central (/settings/hotels): every unit the person may see, with its stage.
import { buildAuthContext, listUnits, rollout } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { orNotFound } from '@/server/admin-page';
import { requirePageSession } from '@/server/session';
import { HotelsList } from './hotels-list';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: `${t('hotels-central')} · ELISAPART` };
}

export default async function Page() {
  const { session } = await requirePageSession();
  const ctx = await buildAuthContext(session.userId, { sessionId: session.sessionId });
  const [list, view] = await orNotFound(() => Promise.all([listUnits(ctx), rollout(ctx)]));
  return <HotelsList list={JSON.parse(JSON.stringify(list))} rollout={JSON.parse(JSON.stringify(view))} />;
}
