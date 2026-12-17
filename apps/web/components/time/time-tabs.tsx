// The tab row of "Dienstplan & Zeit" (step 6, part 2): Dienstplan (EMP-02) · Zeit & Status (EMP-04) · Kollegen
// (EMP-08); "Meine Zeiten" joins with part 3. Each tab only for who may open its page in the hotel looked at (the
// page list's own check, `timeTabsFor` in server/time-tabs.ts); with fewer than two there is no row.
import { useTranslations } from 'next-intl';
import { SectionTabs } from '@/components/admin/section-tabs';

export interface TimeTabsShown {
  roster: boolean;
  status: boolean;
  colleagues: boolean;
}

export function TimeTabs({ shown, current }: { shown: TimeTabsShown; current: '/roster' | '/time' | '/time/colleagues' }) {
  const t = useTranslations('nav');
  const tabs = [
    shown.roster ? { href: '/roster', label: t('roster') } : null,
    shown.status ? { href: '/time', label: t('time-status') } : null,
    shown.colleagues ? { href: '/time/colleagues', label: t('time-colleagues') } : null,
  ].filter((tab) => tab !== null);
  if (tabs.length < 2) return null;
  return <SectionTabs label={t('roster-time')} tabs={tabs} current={current} />;
}
