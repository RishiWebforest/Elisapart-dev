'use client';
// The tabs of the roster (step 5): the week and the shift models; the confirmations join with part 2.
import { useTranslations } from 'next-intl';
import { SectionTabs } from '@/components/admin/section-tabs';

export function RosterTabs({ current }: { current: '/admin/roster' | '/admin/roster/shift-models' }) {
  const tNav = useTranslations('nav');
  const t = useTranslations('shiftmodels');
  return (
    <SectionTabs
      label={tNav('roster-admin')}
      current={current}
      tabs={[
        { href: '/admin/roster', label: tNav('roster-admin') },
        { href: '/admin/roster/shift-models', label: t('shift-models') },
      ]}
    />
  );
}
