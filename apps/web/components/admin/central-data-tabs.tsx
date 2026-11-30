'use client';
// The tabs of "Master data" (SA-08): the central lists, templates (SA-09, slice 2e) and languages (SA-23,
// slice 2g). Each tab is shown to who may open it; one tab alone shows no tab bar.
import { useTranslations } from 'next-intl';
import { SectionTabs } from './section-tabs';

export function CentralDataTabs({
  current,
  masterData,
  templates,
  languages,
}: {
  current: '/settings/master-data' | '/settings/templates' | '/settings/languages';
  masterData: boolean;
  templates: boolean;
  languages: boolean;
}) {
  const tNav = useTranslations('nav');
  const tabs = [
    ...(masterData ? [{ href: '/settings/master-data', label: tNav('master-data-tab') }] : []),
    ...(templates ? [{ href: '/settings/templates', label: tNav('templates') }] : []),
    ...(languages ? [{ href: '/settings/languages', label: tNav('languages') }] : []),
  ];
  if (tabs.length < 2) return null;
  return <SectionTabs label={tNav('master-data')} tabs={tabs} current={current} />;
}
