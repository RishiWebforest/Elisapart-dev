import type { Metadata, Viewport } from 'next';
import { cookies, headers } from 'next/headers';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale } from 'next-intl/server';
import { Plus_Jakarta_Sans } from 'next/font/google';
import type { ReactNode } from 'react';
import { directionOf } from '@/i18n/locales';
import { THEME_COOKIE } from '@/server/cookies';
import './globals.css';

// Downloaded at build time and served from the portal: no browser request to Google (data protection).
const sans = Plus_Jakarta_Sans({
  subsets: ['latin', 'latin-ext'],
  weight: ['400', '500', '600'],
  variable: '--family-sans',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'ELISAPART',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Reading the request headers renders every page per request, so Next.js can put the proxy's CSP
  // nonce on its scripts. The portal is behind sign-in; nothing is served statically anyway.
  await headers();
  const locale = await getLocale();
  // The person's choice of appearance; without one (or "system") the tokens follow the system setting.
  const theme = (await cookies()).get(THEME_COOKIE)?.value;
  return (
    <html lang={locale} dir={directionOf(locale)} data-theme={theme === 'light' || theme === 'dark' ? theme : undefined}>
      <body className={sans.variable}>
        <NextIntlClientProvider>{children}</NextIntlClientProvider>
      </body>
    </html>
  );
}
