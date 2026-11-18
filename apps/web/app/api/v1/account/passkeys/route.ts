// POST /api/v1/account/passkeys: finish registering a passkey and give it a name (COM-04).
import { registerPasskey } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';
import { attestationSchema } from '@/server/webauthn';

const body = z.object({ challengeId: z.uuid(), response: attestationSchema, name: z.string().trim().min(1).max(60) });

export const POST = route({ auth: 'session-restricted', body }, async ({ session, body, client }) => ({
  data: await registerPasskey(session, body, client),
  status: 201,
}));
