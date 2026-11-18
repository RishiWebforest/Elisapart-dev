// DELETE /api/v1/account/devices/:id: forget one of the person's own devices; its sessions end.
import { removeOwnDevice } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const DELETE = route({ auth: 'session-restricted', params: idParams }, async ({ session, params, client }) => {
  await removeOwnDevice(session, params.id, client);
  return { data: null, status: 204 };
});
