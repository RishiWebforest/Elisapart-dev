// Everything behind sign-in. The guard runs on every page; the shell gets what the session may see.
// The frame also surrounds the security page, so it accepts a restricted session; every page except
// the security page refuses one in its own requirePageSession call.
import type { ReactNode } from 'react';
import { AppShell } from '@/components/app-shell';
import { offeredLanguages } from '@/i18n/languages';
import { hasPendingReturnSummary } from '@elisapart/core';
import { redirect } from 'next/navigation';
import { pageContext, requirePageSession } from '@/server/session';

/** Pages a person with a waiting return summary may open: Home (which shows it) and the tasks it links to. */
const OPEN_BEFORE_SUMMARY = (path: string) => path === '/' || path.startsWith('/?') || path.startsWith('/tasks/');

export default async function AppLayout({ children }: { children: ReactNode }) {
  const { overview, session, path } = await requirePageSession({ restricted: 'allowed' });
  // COM-33 (review 05, F-36): the return summary comes before other pages until it is confirmed.
  if (!session.restricted && !OPEN_BEFORE_SUMMARY(path) && (await hasPendingReturnSummary(await pageContext(session)))) redirect('/');
  return (
    <AppShell overview={overview} languages={await offeredLanguages()}>
      {children}
    </AppShell>
  );
}
