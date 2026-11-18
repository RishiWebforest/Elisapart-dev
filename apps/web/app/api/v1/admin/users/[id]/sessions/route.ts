// GET /api/v1/admin/users/:id/sessions: sessions, devices and recent security events of one account (SA-07).
import { userSessions } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => {
  const { hiddenFields, ...data } = await userSessions(ctx, params.id);
  return { data, meta: { hiddenFields } };
});
