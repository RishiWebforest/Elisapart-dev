// Everything behind sign-in. The guard runs on every page; the shell gets what the session may see.
// The frame also surrounds the security page, so it accepts a restricted session; every page except
// the security page refuses one in its own requirePageSession call.
import type { ReactNode } from 'react';
import { AppShell } from '@/components/app-shell';
import { offeredLanguages } from '@/i18n/languages';
import { requirePageSession } from '@/server/session';

export default async function AppLayout({ children }: { children: ReactNode }) {
  // The return summary before other pages (COM-33) is asked by `requirePageSession` on every page.
  const { overview } = await requirePageSession({ restricted: 'allowed' });
  return (
    <AppShell overview={overview} languages={await offeredLanguages()}>
      {children}
    </AppShell>
  );
}
