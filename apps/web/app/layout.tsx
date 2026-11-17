import type { Metadata, Viewport } from 'next';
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
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="de">
      <body>{children}</body>
    </html>
  );
}
