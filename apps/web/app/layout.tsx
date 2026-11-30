import type { Metadata, Viewport } from 'next';
import { cookies, headers } from 'next/headers';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale } from 'next-intl/server';
import { Plus_Jakarta_Sans } from 'next/font/google';
import type { ReactNode } from 'react';
import { offeredLanguages } from '@/i18n/languages';
import { TEXT_COOKIE, THEME_COOKIE } from '@/server/cookies';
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
  const jar = await cookies();
  const theme = jar.get(THEME_COOKIE)?.value;
  // PLAT-54 (slice 2g): the larger type scale of the design tokens, chosen on My profile.
  const large = jar.get(TEXT_COOKIE)?.value === 'large';
  // LG-5: the direction is the language row's.
  const direction = (await offeredLanguages()).find((language) => language.code === locale)?.direction === 'RTL' ? 'rtl' : 'ltr';
  return (
    <html
      lang={locale}
      dir={direction}
      data-theme={theme === 'light' || theme === 'dark' ? theme : undefined}
      data-text={large ? 'large' : undefined}
    >
      <body className={sans.variable}>
        <NextIntlClientProvider>{children}</NextIntlClientProvider>
      </body>
    </html>
  );
}
