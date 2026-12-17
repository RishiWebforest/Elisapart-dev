// Build step 6 (KIO-01 to KIO-03): the reception phone's pages, outside the app's frame (no menu, no session). A
// registered phone speaks the language set for it on ADM-18, whatever the browser says.
import type { Metadata } from 'next';
import { NextIntlClientProvider } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { messagesFor } from '@/i18n/languages';
import { TIME_ZONE } from '@/lib/format';
import { kioskDeviceOfPage } from '@/server/kiosk';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('kiosk');
  return { title: `${t('title')} · ELISAPART` };
}

export default async function KioskLayout({ children }: { children: ReactNode }) {
  const device = await kioskDeviceOfPage();
  if (!device) return children;
  const messages = await messagesFor(device.displayLocale);
  return (
    <NextIntlClientProvider locale={device.displayLocale} timeZone={TIME_ZONE} messages={{ kiosk: messages.kiosk ?? {} }}>
      {children}
    </NextIntlClientProvider>
  );
}
