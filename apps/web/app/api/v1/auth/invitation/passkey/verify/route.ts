// POST /api/v1/auth/invitation/passkey/verify: register the passkey, activate the account, sign in.
import { completeInvitationWithPasskey } from '@elisapart/core';
import { z } from 'zod';
import { linkToken } from '@/server/auth-schemas';
import { DEVICE_COOKIE, SESSION_COOKIE, readCookie, sessionCookies } from '@/server/cookies';
import { route } from '@/server/route';
import { attestationSchema } from '@/server/webauthn';

const body = z.object({ token: linkToken, challengeId: z.uuid(), response: attestationSchema, name: z.string().trim().min(1).max(60) });

export const POST = route({ auth: 'public', body }, async ({ body, request, client }) => {
  const signedIn = await completeInvitationWithPasskey({
    ...body,
    deviceKey: readCookie(request, DEVICE_COOKIE()),
    previousSessionToken: readCookie(request, SESSION_COOKIE()),
    client,
  });
  return { data: { user: signedIn.user, restricted: false, next: '/' }, cookies: sessionCookies(signedIn) };
});
