// POST /api/v1/admin/users/:id/role-assignments/:aid/end: end a role assignment now or after a day (G-9).
import { endRoleAssignment } from '@elisapart/core';
import { z } from 'zod';
import { day, optionalReason, assignmentParams } from '@/server/admin-schemas';
import { route } from '@/server/route';

const body = z.object({ endOn: day.optional(), reason: optionalReason }).optional();

export const POST = route({ auth: 'session', params: assignmentParams, body }, async ({ ctx, params, body }) => ({
  data: await endRoleAssignment(ctx, params.id, params.aid, body ?? {}),
}));
