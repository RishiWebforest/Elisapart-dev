// POST /api/v1/auth/step-up/password: confirm with the password before a critical action.
import { reauthenticateWithPassword } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

const body = z.object({ password: z.string().min(1).max(1024) });

export const POST = route({ auth: 'session-restricted', body }, async ({ session, body, client }) => {
  const { validUntil } = await reauthenticateWithPassword(session, body.password, client);
  return { data: { validUntil: validUntil.toISOString() } };
});
