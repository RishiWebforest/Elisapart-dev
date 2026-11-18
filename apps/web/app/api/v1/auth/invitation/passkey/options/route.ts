// POST /api/v1/auth/invitation/passkey/options: first sign-in from an invitation, with a passkey.
import { invitationPasskeyOptions } from '@elisapart/core';
import { z } from 'zod';
import { linkToken } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const POST = route({ auth: 'public', body: z.object({ token: linkToken }) }, async ({ body }) => ({
  data: await invitationPasskeyOptions(body.token),
}));
