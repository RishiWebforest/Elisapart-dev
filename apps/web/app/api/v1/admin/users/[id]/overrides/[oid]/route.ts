// PUT /api/v1/admin/users/:id/overrides/:oid: grant or deny one right to a person, optionally for a
// time (SA-05 "Add right"; G-1…G-5, G-8). A sensitive right needs a fresh identity check.
import { grantRight } from '@elisapart/core';
import { z } from 'zod';
import { day, newOverrideParams, optionalReason, permissionKey, recordScope, scope } from '@/server/admin-schemas';
import { route } from '@/server/route';

const body = z.object({
  permissionKey,
  effect: z.enum(['GRANT', 'DENY']),
  recordScope: recordScope.optional(),
  ...scope,
  validFrom: day.optional(),
  validTo: day.nullable().optional(),
  reason: optionalReason,
});

export const PUT = route({ auth: 'session', params: newOverrideParams, body }, async ({ ctx, session, params, body }) => ({
  data: await grantRight(ctx, session, params.id, params.oid, body),
  status: 201,
}));
