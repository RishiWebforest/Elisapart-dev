// The session for server-rendered pages (the API routes use route.ts). A page load is the person's
// own activity; Next.js prefetches are not.
import {
  authenticateSession,
  contextForSession,
  hasPendingReturnSummary,
  isAppError,
  sessionOverview,
  type AuthContext,
  type SessionOverview,
  type SessionState,
} from '@elisapart/core';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { SESSION_COOKIE } from './cookies';

const SECURITY_PAGE = '/account/security';

/** Pages a person with a waiting return summary may open: Home (which shows it) and the tasks it links to. */
const OPEN_BEFORE_SUMMARY = (path: string) => path === '/' || path.startsWith('/?') || path.startsWith('/tasks/');

export interface PageSession {
  session: SessionState;
  overview: SessionOverview;
  path: string;
}

/**
 * Signed out → /login, locked → /lock; both return to `path` afterwards. A restricted session (an
 * account that must still add a passkey) is sent to the security page unless the caller is that
 * page or the frame around all pages: `restricted: 'allowed'`. That decision never reads a request
 * header: `x-pathname` is only where to come back to (review 01, F-03).
 */
export async function requirePageSession(options: { restricted?: 'allowed' } = {}): Promise<PageSession> {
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
  if (session.restricted && options.restricted !== 'allowed') redirect(SECURITY_PAGE);
  // COM-33 (review 05, F-36; review 07, F-05): the return summary comes before other pages until it is
  // confirmed. Asked here, on every page, because a page change inside the app renders the page again but
  // not the shared frame around it; `x-pathname` is set by the proxy for those requests too.
  if (!session.restricted && !OPEN_BEFORE_SUMMARY(path) && (await hasPendingReturnSummary(await contextForSession(session)))) redirect('/');
  return { session, overview: await sessionOverview(session), path };
}

/**
 * The rights context a page reads with. While the person views as someone else (SA-14) it is that
 * person's context, limited to what both may see; `own` gives the person's own one even then.
 */
export function pageContext(session: SessionState, options: { own?: boolean } = {}): Promise<AuthContext> {
  // Second barrier behind requirePageSession: no page loads data for a restricted session.
  if (session.restricted) redirect(SECURITY_PAGE);
  return contextForSession(session, options);
}

/** Group-level functions the person holds (support access, view as user), for tabs and links. */
export function holdsGroupRight(overview: SessionOverview, key: string): boolean {
  return overview.permissions?.group?.includes(key) ?? false;
}

export const SUPPORT_RIGHT = 'admin.support_access_manage';
export const VIEW_AS_RIGHT = 'admin.view_as';
