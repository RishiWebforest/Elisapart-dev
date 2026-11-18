// POST /api/v1/auth/unlock/password: unlock a locked session with the password (COM-03).
import { reauthenticateWithPassword } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

const body = z.object({ password: z.string().min(1).max(1024) });

export const POST = route({ auth: 'session-any', body }, async ({ session, body, client }) => {
  await reauthenticateWithPassword(session, body.password, client);
  return { data: { ok: true } };
});
