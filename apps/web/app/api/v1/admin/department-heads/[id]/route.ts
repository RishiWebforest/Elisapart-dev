// PUT /api/v1/admin/department-heads/:id (step 3, E-17): a person heads a department of a hotel from a day.
import { setDepartmentHead } from '@elisapart/core';
import { z } from 'zod';
import { day } from '@/server/admin-schemas';
import { newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

const body = z.object({ unitDepartmentId: z.uuid(), employeeId: z.uuid(), effectiveFrom: day });

export const PUT = route({ auth: 'session', params: newIdParams, body }, async ({ ctx, params, body }) => ({
  data: await setDepartmentHead(ctx, params.id, body),
}));
