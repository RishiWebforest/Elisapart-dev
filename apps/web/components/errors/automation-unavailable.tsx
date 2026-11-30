'use client';
// COM-23, the shared notice "Automation unavailable – manual input required" (PLAT-06; slice 2h): a page
// that depends on an interface shows it when the interface is switched off, set to manual or failing
// (`interfaceState(...).usable` is false), and offers its manual way below. The text under the title is
// the caller's: what is missing and what to do by hand.
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { Alert } from '@/components/ui/alert';

export function AutomationUnavailable({ children }: { children?: ReactNode }) {
  const t = useTranslations('errors');
  return (
    <Alert tone="warning" title={t('automation-unavailable-manual-input-required')}>
      {children}
    </Alert>
  );
}
