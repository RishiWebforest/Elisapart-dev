// ADM-60 Apartment history (/admin/apartments/[id], build step 4): one apartment or area with its notes and
// its history. Tickets, maintenance and technical items join with build step 13.
import { getLocation, isUuid } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { orNotFound } from '@/server/admin-page';
import { pageContext, requirePageSession } from '@/server/session';
import { LocationDetailPage } from './location-detail';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: `${t('apartments')} · ELISAPART` };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const { session } = await requirePageSession();
  const ctx = await pageContext(session);
  const location = await orNotFound(() => getLocation(ctx, id));
  return <LocationDetailPage location={JSON.parse(JSON.stringify(location))} />;
}
