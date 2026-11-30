// POST /api/v1/auth/password: sign in with e-mail address and password (COM-01).
import { signInWithPassword } from '@elisapart/core';
import { z } from 'zod';
import { DEVICE_COOKIE, SESSION_COOKIE, readCookie, sessionCookies } from '@/server/cookies';
import { route } from '@/server/route';

const body = z.object({ email: z.string().min(1).max(320), password: z.string().min(1).max(1024) });

export const POST = route({ auth: 'public', body }, async ({ body, request, client }) => {
  const signedIn = await signInWithPassword({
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
