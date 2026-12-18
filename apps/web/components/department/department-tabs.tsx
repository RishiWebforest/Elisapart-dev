// The tab row of "Abteilung" (DH-04 frame 287:3264): Übersicht (DH-01) · Dienstplan-Entwurf (DH-02) · Korrekturen
// (DH-04, step 6, part 3; only with the right, frame 287:4955). "Urlaubsmeinungen" joins with step 7. Which tabs show
// is worked out once, by `departmentTabsFor` in server/department-tabs.ts.
import { useTranslations } from 'next-intl';
import { SectionTabs } from '@/components/admin/section-tabs';

export interface DepartmentTabsShown {
  corrections: boolean;
}

export function DepartmentTabs({
  shown,
  current,
}: {
  shown: DepartmentTabsShown;
  current: '/department' | '/department/roster-draft' | '/department/corrections';
}) {
  const t = useTranslations('departmenthead');
  const tNav = useTranslations('nav');
  const tabs = [
    { href: '/department', label: t('overview') },
    { href: '/department/roster-draft', label: t('draft') },
    shown.corrections ? { href: '/department/corrections', label: t('corrections') } : null,
  ].filter((tab) => tab !== null);
  return <SectionTabs label={tNav('department')} tabs={tabs} current={current} />;
}
