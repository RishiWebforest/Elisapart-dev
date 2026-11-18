// DELETE /api/v1/account/sessions/:id: end one of the person's own sessions.
import { endOwnSession } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const DELETE = route({ auth: 'session-restricted', params: idParams }, async ({ session, params, client }) => {
  await endOwnSession(session, params.id, client);
  return { data: null, status: 204 };
});
