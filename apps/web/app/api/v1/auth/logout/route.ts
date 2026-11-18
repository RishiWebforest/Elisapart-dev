// POST /api/v1/auth/logout: ends the current session. Works on a locked session; idempotent.
import { signOut } from '@elisapart/core';
import { clearSessionCookie, readCookie, SESSION_COOKIE } from '@/server/cookies';
import { route } from '@/server/route';

export const POST = route({ auth: 'public' }, async ({ request, client }) => {
  await signOut(readCookie(request, SESSION_COOKIE()), client);
  return { data: null, status: 204, cookies: clearSessionCookie() };
});
