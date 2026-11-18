// POST /api/v1/auth/password-reset/request: "forgot password" (COM-02). Always 202, whether or not
// the address has an account.
import { requestPasswordReset } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

const body = z.object({ email: z.string().min(1).max(320) });

export const POST = route({ auth: 'public', body }, async ({ body, client }) => {
  await requestPasswordReset({ email: body.email, client });
  return { data: { sent: true }, status: 202 };
});
