// The tab row of "Zeit & Abwesenheiten" (step 6, part 2; ADM-07 frame 187:16970): Live-Status (ADM-07) · Zeiterfassung
// (ADM-08, part 3) · Korrekturen (ADM-09) · Einstellungen (ADM-18). "Monatsabschluss" joins with step 8. Each tab only for who
// may open its page in the hotel looked at (`timeAdminTabsFor` in server/time-tabs.ts); with fewer than two there is
// no row.
import { useTranslations } from 'next-intl';
import { SectionTabs } from '@/components/admin/section-tabs';

export interface TimeAdminTabsShown {
  live: boolean;
  records: boolean;
  corrections: boolean;
  settings: boolean;
}

export function TimeAdminTabs({
  shown,
  current,
}: {
  shown: TimeAdminTabsShown;
  current: '/admin/time/live' | '/admin/time/records' | '/admin/time/corrections' | '/admin/time/settings';
}) {
  const t = useTranslations('nav');
  const tabs = [
    shown.live ? { href: '/admin/time/live', label: t('time-live') } : null,
    shown.records ? { href: '/admin/time/records', label: t('time-records-admin') } : null,
    shown.corrections ? { href: '/admin/time/corrections', label: t('time-corrections-admin') } : null,
    shown.settings ? { href: '/admin/time/settings', label: t('time-settings') } : null,
  ].filter((tab) => tab !== null);
  if (tabs.length < 2) return null;
  return <SectionTabs label={t('time-absences')} tabs={tabs} current={current} />;
}
