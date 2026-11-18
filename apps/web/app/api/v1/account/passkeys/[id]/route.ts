// PATCH /api/v1/account/passkeys/:id: rename a passkey. DELETE: remove it (needs a recent check).
import { removePasskey, renamePasskey } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

const body = z.object({ name: z.string().trim().min(1).max(60) });

export const PATCH = route({ auth: 'session-restricted', params: idParams, body }, async ({ session, params, body }) => ({
  data: await renamePasskey(session, params.id, body.name),
}));

export const DELETE = route({ auth: 'session-restricted', params: idParams }, async ({ session, params, client }) => {
  await removePasskey(session, params.id, client);
  return { data: null, status: 204 };
});
