// SA-11 Notifications & reminders (/settings/notifications, slice 2b): the central rules for all hotels.
// Under the menu entry "Rules"; the other tabs of the frame come with their modules.
import { notificationRules } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { orNotFound } from '@/server/admin-page';
import { requirePage } from '@/server/pages';
import { holdsGroupRight } from '@/server/session';
import { NotificationRules } from './notification-rules';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('rules');
  return { title: `${t('title')} · ELISAPART` };
}

export default async function Page() {
  const { ctx, overview } = await requirePage();
  const rules = await orNotFound(() => notificationRules(ctx));
  return (
    <NotificationRules
      initial={JSON.parse(JSON.stringify(rules))}
      viewing={Boolean(ctx.viewAs)}
      retention={holdsGroupRight(overview, 'admin.retention_manage')}
      time={holdsGroupRight(overview, 'time.standards_central')}
    />
  );
}
