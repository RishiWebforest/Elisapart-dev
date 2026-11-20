// COM-04 Passkeys & security (/account/security).
import { accountSecurity, signInSettings } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { redirect } from 'next/navigation';
import { requirePageSession } from '@/server/session';
import { SecurityPage } from './security-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth');
  return { title: `${t('security')} · ELISAPART` };
}

export default async function Page() {
  const { session } = await requirePageSession({ restricted: 'allowed' });
  // A person's own security settings are not part of a view of someone else's portal (SA-14).
  if (session.viewAsSessionId) redirect('/settings/view-as');
  const [security, settings] = await Promise.all([accountSecurity(session), signInSettings()]);
  return (
    <SecurityPage security={JSON.parse(JSON.stringify(security))} minLength={settings.passwordMinLength} restricted={session.restricted} />
  );
}
