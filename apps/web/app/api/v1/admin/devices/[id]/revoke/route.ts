// POST /api/v1/admin/devices/:id/revoke: forget one of another person's devices (SA-07).
import { adminRevokeDevice } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const POST = route({ auth: 'session', params: idParams }, async ({ ctx, params, client }) => {
  await adminRevokeDevice(ctx, params.id, client);
  return { data: null, status: 204 };
});
