'use client';
// The tabs of "Audit & Support": the audit search (SA-13, slice 2d), view as user (SA-14) and System status
// (SA-16, slice 2h). Each tab is shown to who may open it; one tab alone shows no tab bar.
import { useTranslations } from 'next-intl';
import { SectionTabs } from './section-tabs';

export function AuditTabs({
  current,
  audit,
  viewAs,
  status,
}: {
  current: '/settings/audit' | '/settings/view-as' | '/settings/system';
  audit: boolean;
  viewAs: boolean;
  status: boolean;
}) {
  const tNav = useTranslations('nav');
  const tAudit = useTranslations('audit');
  const tabs = [
    ...(audit ? [{ href: '/settings/audit', label: tAudit('tab-audit') }] : []),
    ...(viewAs ? [{ href: '/settings/view-as', label: tNav('view-as-user') }] : []),
    ...(status ? [{ href: '/settings/system', label: tNav('system-status') }] : []),
  ];
  if (tabs.length < 2) return null;
  return <SectionTabs label={tNav('audit-support')} tabs={tabs} current={current} />;
}
