// SA-03 Hotel settings (/settings/hotels/[id]): master data, branding, module stages, go-live.
import { getUnit, isAppError, isUuid, recordFiles } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { orNotFound } from '@/server/admin-page';
import { pageContext, requirePageSession } from '@/server/session';
import { HotelSettings } from './hotel-settings';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('system');
  return { title: `${t('hotel-settings')} · ELISAPART` };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session } = await requirePageSession();
  if (!isUuid(id)) notFound();
  const ctx = await pageContext(session);
  // Another hotel, an unknown id, or no right to see settings: the page does not exist.
  const unit = await orNotFound(() => getUnit(ctx, id));
  // The two logos (slice 2c): read with the hotel's settings; whoever may not read them sees the text only.
  const logos = await Promise.all([recordFiles(ctx, 'Unit', id, 'logo'), recordFiles(ctx, 'Unit', id, 'logo-dark')]).then(
    ([light, dark]) => ({ light, dark }),
    (error: unknown) => {
      if (isAppError(error)) return null;
      throw error;
    },
  );
  return <HotelSettings initial={JSON.parse(JSON.stringify(unit))} logos={logos ? JSON.parse(JSON.stringify(logos)) : null} />;
}
