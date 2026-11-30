'use client';
// The tabs of "Interfaces": the interfaces (SA-12) and the processor register (SA-28), slice 2h. The
// register is shown to who may keep it; one tab alone shows no tab bar.
import { useTranslations } from 'next-intl';
import { SectionTabs } from './section-tabs';

export function InterfaceTabs({ current, processors }: { current: '/settings/interfaces' | '/settings/processors'; processors: boolean }) {
  const tNav = useTranslations('nav');
  if (!processors) return null;
  return (
    <SectionTabs
      label={tNav('interfaces')}
      tabs={[
        { href: '/settings/interfaces', label: tNav('interfaces') },
        { href: '/settings/processors', label: tNav('processors') },
      ]}
      current={current}
    />
  );
}
