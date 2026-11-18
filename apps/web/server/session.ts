// The session for server-rendered pages (the API routes use route.ts). A page load is the person's
// own activity; Next.js prefetches are not.
import { authenticateSession, isAppError, sessionOverview, type SessionOverview, type SessionState } from '@elisapart/core';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { SESSION_COOKIE } from './cookies';

export interface PageSession {
  session: SessionState;
  overview: SessionOverview;
  path: string;
}

/** Signed out → /login, locked → /lock, restricted → only the security page. Returns to `path` afterwards. */
export async function requirePageSession(): Promise<PageSession> {
  const head = await headers();
  const path = head.get('x-pathname') ?? '/';
  const token = (await cookies()).get(SESSION_COOKIE())?.value;
  let session: SessionState;
  try {
    session = await authenticateSession(token, {
      background: head.get('next-router-prefetch') !== null || head.get('purpose') === 'prefetch',
      allowLocked: true,
      allowRestricted: true,
      client: { ip: head.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null, userAgent: head.get('user-agent') },
    });
  } catch (error) {
    if (isAppError(error)) redirect(`/login?next=${encodeURIComponent(path)}`);
    throw error;
  }
  if (session.locked) redirect(`/lock?next=${encodeURIComponent(path)}`);
  if (session.restricted && !path.startsWith('/account/security')) redirect('/account/security');
  return { session, overview: await sessionOverview(session), path };
}
