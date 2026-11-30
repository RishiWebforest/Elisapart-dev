'use client';
// The tabs of "Rules" (SA-11 notifications, SA-15 retention, slice 2f); the other rule screens of the
// frame come with their modules.
import { useTranslations } from 'next-intl';
import { SectionTabs } from './section-tabs';

export function RulesTabs({ current, retention }: { current: '/settings/notifications' | '/settings/retention'; retention: boolean }) {
  const t = useTranslations('retention');
  if (!retention) return null;
  return (
    <SectionTabs
      label={t('tabs')}
      current={current}
      tabs={[
        { href: '/settings/notifications', label: t('tab-notifications') },
        { href: '/settings/retention', label: t('tab-retention') },
      ]}
    />
  );
}
