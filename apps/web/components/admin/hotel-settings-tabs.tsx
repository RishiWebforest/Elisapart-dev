'use client';
// The tabs of "Hotel settings" (ADM-79): the hotel's own list values, its templates (slice 2e) and the
// data import (ADM-80, slice 2g). Each tab is shown to who may open it; one tab alone shows no tab bar.
import { useTranslations } from 'next-intl';
import { SectionTabs } from './section-tabs';

export function HotelSettingsTabs({
  current,
  masterData,
  templates,
  imports,
}: {
  current: '/admin/master-data' | '/admin/templates' | '/admin/import';
  masterData: boolean;
  templates: boolean;
  imports: boolean;
}) {
  const tNav = useTranslations('nav');
  const tabs = [
    ...(masterData ? [{ href: '/admin/master-data', label: tNav('local-master-data-tab') }] : []),
    ...(templates ? [{ href: '/admin/templates', label: tNav('templates') }] : []),
    ...(imports ? [{ href: '/admin/import', label: tNav('data-import') }] : []),
  ];
  if (tabs.length < 2) return null;
  return <SectionTabs label={tNav('hotel-settings')} tabs={tabs} current={current} />;
}
