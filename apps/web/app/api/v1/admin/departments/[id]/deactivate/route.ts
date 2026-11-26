// POST /api/v1/admin/departments/:id/deactivate: takes a department out of the central list (rule E-11): refused while a hotel has it
// switched on with current or future employees (DEPARTMENT_IN_USE).
import { setDepartmentActive } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { version } from '@/server/hr-schemas';
import { route } from '@/server/route';

export const POST = route({ auth: 'session', params: idParams, body: z.object({ version }) }, async ({ ctx, params, body }) => ({
  data: await setDepartmentActive(ctx, params.id, { version: body.version, active: false }),
}));
