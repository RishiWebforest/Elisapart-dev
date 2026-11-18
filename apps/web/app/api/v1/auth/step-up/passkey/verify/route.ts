// POST /api/v1/auth/step-up/passkey/verify: confirm before a critical action.
import { reauthenticateWithPasskey } from '@elisapart/core';
import { route } from '@/server/route';
import { verifyBody } from '@/server/webauthn';

export const POST = route({ auth: 'session-restricted', body: verifyBody }, async ({ session, body, client }) => {
  const { validUntil } = await reauthenticateWithPasskey(session, body, client);
  return { data: { ok: true, validUntil: validUntil.toISOString() } };
});
