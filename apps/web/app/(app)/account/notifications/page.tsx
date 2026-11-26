// COM-08 Notification settings (/account/notifications, slice 2b): push or bundled, the group
// switches, the quiet period and push on this device. Reached from the account menu.
import { notificationSettings } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { redirect } from 'next/navigation';
import { pageContext, requirePageSession } from '@/server/session';
import { NotificationSettingsPage } from './notification-settings';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('notifications');
  return { title: `${t('title')} · ELISAPART` };
}

export default async function Page() {
  const { session } = await requirePageSession();
  // A person's own settings are not part of a view of someone else's portal (SA-14).
  if (session.viewAsSessionId) redirect('/settings/view-as');
  const settings = await notificationSettings(await pageContext(session), session.sessionId);
  return <NotificationSettingsPage initial={JSON.parse(JSON.stringify(settings))} />;
}
