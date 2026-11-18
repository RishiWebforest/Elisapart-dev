// POST /api/v1/auth/account-tokens/check: is this e-mailed link still good, and what is it for?
import { checkAccountToken } from '@elisapart/core';
import { z } from 'zod';
import { linkToken } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const POST = route({ auth: 'public', body: z.object({ token: linkToken }) }, async ({ body }) => ({
  data: { ...(await checkAccountToken(body.token)), valid: true },
}));
