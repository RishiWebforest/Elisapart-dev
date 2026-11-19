// POST /api/v1/admin/users/:id/invitation: send the invitation again (U-5).
import { resendInvitation } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const POST = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => {
  await resendInvitation(ctx, params.id);
  return { data: { queued: true }, status: 202 };
});
