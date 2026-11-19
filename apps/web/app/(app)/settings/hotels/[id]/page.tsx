// SA-03 Hotel settings (/settings/hotels/[id]): master data, branding, module stages, go-live.
import { buildAuthContext, getUnit } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { orNotFound } from '@/server/admin-page';
import { requirePageSession } from '@/server/session';
import { HotelSettings } from './hotel-settings';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('system');
  return { title: `${t('hotel-settings')} · ELISAPART` };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session } = await requirePageSession();
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const ctx = await buildAuthContext(session.userId, { sessionId: session.sessionId });
  // Another hotel, an unknown id, or no right to see settings: the page does not exist.
  const unit = await orNotFound(() => getUnit(ctx, id));
  return <HotelSettings initial={JSON.parse(JSON.stringify(unit))} />;
}
