// POST /api/v1/auth/unlock/passkey/verify: unlock a locked session (COM-03).
import { reauthenticateWithPasskey } from '@elisapart/core';
import { route } from '@/server/route';
import { verifyBody } from '@/server/webauthn';

export const POST = route({ auth: 'session-any', body: verifyBody }, async ({ session, body, client }) => {
  const { validUntil } = await reauthenticateWithPasskey(session, body, client);
  return { data: { ok: true, validUntil: validUntil.toISOString() } };
});
