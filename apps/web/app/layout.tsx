import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'ELISAPART',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
};

// Languages (next-intl, de default, en) come with sign-in in step 1.
export default async function RootLayout({ children }: { children: ReactNode }) {
  // Reading the request headers renders every page per request, so Next.js can put the proxy's CSP
  // nonce on its scripts. The portal is behind sign-in; nothing is served statically anyway.
  await headers();
  return (
    <html lang="de">
      <body>{children}</body>
    </html>
  );
}
