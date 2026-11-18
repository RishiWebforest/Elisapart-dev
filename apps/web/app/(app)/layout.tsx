// Everything behind sign-in. The guard runs on every page; the shell gets what the session may see.
import type { ReactNode } from 'react';
import { AppShell } from '@/components/app-shell';
import { requirePageSession } from '@/server/session';

export default async function AppLayout({ children }: { children: ReactNode }) {
  const { overview } = await requirePageSession();
  return <AppShell overview={overview}>{children}</AppShell>;
}
