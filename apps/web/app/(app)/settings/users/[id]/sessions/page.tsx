// SA-07 Sessions & devices of one account (/settings/users/[id]/sessions).
import { buildAuthContext, isAppError, userSessions } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { requirePageSession } from '@/server/session';
import { UserSessions } from './user-sessions';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('system');
  return { title: `${t('sessions-devices')} · ELISAPART` };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session } = await requirePageSession();
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const ctx = await buildAuthContext(session.userId, { sessionId: session.sessionId });
  let view: Awaited<ReturnType<typeof userSessions>>;
  try {
    view = await userSessions(ctx, id);
  } catch (error) {
    // Another hotel's account, an unknown one, or no right to manage sessions: the page does not exist.
    if (isAppError(error) && (error.status === 404 || error.status === 403)) notFound();
    throw error;
  }
  return <UserSessions view={JSON.parse(JSON.stringify(view))} />;
}
