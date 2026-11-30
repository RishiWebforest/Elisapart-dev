// COM-21 My data & privacy (/account/privacy, slice 2g part 2; DP-1 to DP-4, decisions D-3, D-4): for
// everyone who signs in. Own documents and deleting own uploads come with the personnel file (step 3).
import { accountProfile, myPrivacy } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { redirect } from 'next/navigation';
import { pageContext, requirePageSession } from '@/server/session';
import { PrivacyPage } from './privacy-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('privacy');
  return { title: `${t('my-data-privacy')} · ELISAPART` };
}

export default async function Page() {
  const { session } = await requirePageSession();
  // One's own data is not part of a view of someone else's portal (SA-14).
  if (session.viewAsSessionId) redirect('/settings/view-as');
  const ctx = await pageContext(session, { own: true });
  const [profile, privacy] = await Promise.all([accountProfile(session, ctx), myPrivacy(ctx)]);
  return <PrivacyPage profile={JSON.parse(JSON.stringify(profile))} privacy={JSON.parse(JSON.stringify(privacy))} />;
}
