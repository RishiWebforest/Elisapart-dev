// POST /api/v1/account/password: change the password (needs the current one), or set a first one
// (needs a recent check). Every other session of the person ends.
import { changePassword } from '@elisapart/core';
import { z } from 'zod';
import { newPassword } from '@/server/auth-schemas';
import { route } from '@/server/route';

const body = z.object({ currentPassword: z.string().max(1024).optional(), endOtherSessions: z.boolean().optional(), ...newPassword });

export const POST = route({ auth: 'session-restricted', body }, async ({ session, body, client }) => ({
  data: await changePassword(session, body, client),
}));
