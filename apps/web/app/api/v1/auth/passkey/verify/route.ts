// POST /api/v1/auth/passkey/verify: finish a passkey sign-in and set the cookies.
import { signInWithPasskey } from '@elisapart/core';
import { DEVICE_COOKIE, SESSION_COOKIE, readCookie, sessionCookies } from '@/server/cookies';
import { route } from '@/server/route';
import { verifyBody } from '@/server/webauthn';

export const POST = route({ auth: 'public', body: verifyBody }, async ({ body, request, client }) => {
  const signedIn = await signInWithPasskey({
    ...body,
    deviceKey: readCookie(request, DEVICE_COOKIE()),
    previousSessionToken: readCookie(request, SESSION_COOKIE()),
    client,
  });
  return { data: { user: signedIn.user, restricted: false, next: '/' }, cookies: sessionCookies(signedIn) };
});
