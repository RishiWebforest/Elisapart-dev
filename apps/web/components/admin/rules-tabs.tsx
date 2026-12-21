'use client';
// The tabs of "Rules": SA-20 time and absence (step 6, part 4, slice 4c-2), SA-11 notifications, SA-15 retention
// (slice 2f); the other rule screens of the frame come with their modules. Each tab only with its right; no row with
// fewer than two tabs.
import { useTranslations } from 'next-intl';
import { SectionTabs } from './section-tabs';

export function RulesTabs({
  current,
  retention,
  time = false,
}: {
  current: '/settings/time' | '/settings/notifications' | '/settings/retention';
  retention: boolean;
  /** SA-20: the person holds `time.standards_central`. */
  time?: boolean;
}) {
  const t = useTranslations('retention');
  const tabs = [
    ...(time ? [{ href: '/settings/time', label: t('tab-time') }] : []),
    { href: '/settings/notifications', label: t('tab-notifications') },
    ...(retention ? [{ href: '/settings/retention', label: t('tab-retention') }] : []),
  ];
  if (tabs.length < 2) return null;
  return <SectionTabs label={t('tabs')} current={current} tabs={tabs} />;
}
