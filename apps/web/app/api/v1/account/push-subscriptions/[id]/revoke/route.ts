// POST /api/v1/account/push-subscriptions/:id/revoke: this device no longer allows push (COM-08).
import { revokePushSubscription } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const POST = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => {
  await revokePushSubscription(ctx, params.id);
  return { data: null, status: 204 };
});
