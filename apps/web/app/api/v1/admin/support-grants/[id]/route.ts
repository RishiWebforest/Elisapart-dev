// PUT /api/v1/admin/support-grants/:id: grants support access for one hotel and a fixed time
// (SA-25; rules P-1…P-3, P-6). Needs a fresh identity check. The same id again returns the grant.
import { grantSupportAccess } from '@elisapart/core';
import { z } from 'zod';
import { permissionKey, reason } from '@/server/admin-schemas';
import { newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

const body = z.object({
  supportUserId: z.uuid(),
  unitId: z.uuid(),
  areas: z.array(z.string().regex(/^[a-z-]{2,40}$/)).max(40),
  includedSensitiveKeys: z.array(permissionKey).max(40).optional(),
  confirmations: z.array(permissionKey).max(40).optional(),
  startsAt: z.iso.datetime({ offset: true }).optional(),
  endsAt: z.iso.datetime({ offset: true }),
  reason,
});

export const PUT = route({ auth: 'session', params: newIdParams, body }, async ({ ctx, session, params, body, client }) => ({
  status: 201,
  data: await grantSupportAccess(
    ctx,
    session,
    params.id,
    { ...body, startsAt: body.startsAt ? new Date(body.startsAt) : undefined, endsAt: new Date(body.endsAt) },
    client,
  ),
}));
