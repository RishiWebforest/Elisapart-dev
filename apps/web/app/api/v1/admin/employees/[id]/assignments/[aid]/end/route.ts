// POST /api/v1/admin/employees/:id/assignments/:aid/end: ends a further hotel on a day.
import { endAssignment } from '@elisapart/core';
import { z } from 'zod';
import { day } from '@/server/admin-schemas';
import { employeeAssignmentParams, version } from '@/server/hr-schemas';
import { route } from '@/server/route';

export const POST = route(
  { auth: 'session', params: employeeAssignmentParams, body: z.object({ version, effectiveTo: day }) },
  async ({ ctx, params, body }) => ({ data: await endAssignment(ctx, params.id, params.aid, body) }),
);
