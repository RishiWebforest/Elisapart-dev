// POST /api/v1/admin/users/:id/password-reset: send the person a reset link. Nobody sees a password (A-18).
import { sendPasswordResetLink } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const POST = route({ auth: 'session', params: idParams }, async ({ ctx, params, client }) => {
  await sendPasswordResetLink(ctx, params.id, client);
  return { data: { queued: true }, status: 202 };
});
