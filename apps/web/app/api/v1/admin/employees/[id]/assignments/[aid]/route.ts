// /api/v1/admin/employees/:id/assignments/:aid: a person's assignment to a hotel. PUT adds a further
// hotel under a client id (E-3); PATCH changes department or function from a date.
import { addAssignment, changeAssignment } from '@elisapart/core';
import { z } from 'zod';
import { day } from '@/server/admin-schemas';
import { employeeAssignmentParams, functionValueId, newEmployeeAssignmentParams, version } from '@/server/hr-schemas';
import { route } from '@/server/route';

const add = z.object({ unitId: z.uuid(), unitDepartmentId: z.uuid(), functionValueId, effectiveFrom: day });

export const PUT = route({ auth: 'session', params: newEmployeeAssignmentParams, body: add }, async ({ ctx, params, body }) => ({
  data: await addAssignment(ctx, params.id, params.aid, body),
  status: 201,
}));

const change = z.object({ version, effectiveFrom: day, unitDepartmentId: z.uuid(), functionValueId });

export const PATCH = route({ auth: 'session', params: employeeAssignmentParams, body: change }, async ({ ctx, params, body }) => ({
  data: await changeAssignment(ctx, params.id, params.aid, body),
}));
