// POST /api/v1/admin/sessions/:id/end: end one session of another person (SA-07).
import { adminEndSession } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const POST = route({ auth: 'session', params: idParams }, async ({ ctx, params, client }) => {
  await adminEndSession(ctx, params.id, client);
  return { data: null, status: 204 };
});
