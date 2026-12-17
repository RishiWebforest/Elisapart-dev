// Build step 6, part 1 (docs/plans/time-clock.md, T-1, T-28): the reception phone's pages. They never use the app's
// session pages: the PIN pad and the buttons know the phone by its key alone, and the setup page shows its card to
// whoever is (or is not) signed in on the phone.
import { authenticateSession, isAppError, kioskDeviceForKey, type KioskDeviceSession, type SessionState } from '@elisapart/core';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { KIOSK_COOKIE, SESSION_COOKIE } from './cookies';

/**
 * The registered phone this browser is, by its key cookie; null for none, or a replaced or revoked one. Once per
 * request (the layout and the page both ask).
 */
export const kioskDeviceOfPage = cache(async (): Promise<KioskDeviceSession | null> =>
  kioskDeviceForKey((await cookies()).get(KIOSK_COOKIE())?.value, new Date()),
);

/**
 * KIO-03: the session of whoever is signed in on the phone, or null without one (the page then shows "not
 * registered" with the way to sign in). A locked session goes to the lock screen and comes back; an account that
 * must still add a passkey counts as not signed in here.
 */
export async function setupPageSession(path: string): Promise<SessionState | null> {
  const head = await headers();
  let session: SessionState;
  try {
    session = await authenticateSession((await cookies()).get(SESSION_COOKIE())?.value, {
      background: head.get('next-router-prefetch') !== null || head.get('purpose') === 'prefetch',
      allowLocked: true,
      allowRestricted: true,
      client: { ip: head.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null, userAgent: head.get('user-agent') },
    });
  } catch (error) {
    if (isAppError(error)) return null;
    throw error;
  }
  if (session.locked) redirect(`/lock?next=${encodeURIComponent(path)}`);
  return session.restricted ? null : session;
}
