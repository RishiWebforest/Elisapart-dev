// POST /api/v1/auth/password-reset/complete: set the new password from the link and sign in (COM-02).
import { completePasswordReset } from '@elisapart/core';
import { z } from 'zod';
import { linkToken, newPassword } from '@/server/auth-schemas';
import { DEVICE_COOKIE, SESSION_COOKIE, readCookie, sessionCookies } from '@/server/cookies';
import { route } from '@/server/route';

const body = z.object({ token: linkToken, ...newPassword });

export const POST = route({ auth: 'public', body }, async ({ body, request, client }) => {
  const signedIn = await completePasswordReset({
    ...body,
    deviceKey: readCookie(request, DEVICE_COOKIE()),
    previousSessionToken: readCookie(request, SESSION_COOKIE()),
    client,
  });
  return {
    data: { user: signedIn.user, restricted: signedIn.restricted, next: signedIn.restricted ? '/account/security' : '/' },
    cookies: sessionCookies(signedIn),
  };
});
