// POST /api/v1/admin/users/:id/overrides/:oid/revoke: end an individual right now.
import { revokeRight } from '@elisapart/core';
import { z } from 'zod';
import { optionalReason, overrideParams } from '@/server/admin-schemas';
import { route } from '@/server/route';

const body = z.object({ reason: optionalReason }).optional();

export const POST = route({ auth: 'session', params: overrideParams, body }, async ({ ctx, params, body }) => ({
  data: await revokeRight(ctx, params.id, params.oid, body ?? {}),
}));
