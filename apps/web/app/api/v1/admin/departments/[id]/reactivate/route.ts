// POST /api/v1/admin/departments/:id/reactivate: takes a department back into the central list (rule E-11); hotels
// switch it on again themselves.
import { setDepartmentActive } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { version } from '@/server/hr-schemas';
import { route } from '@/server/route';

export const POST = route({ auth: 'session', params: idParams, body: z.object({ version }) }, async ({ ctx, params, body }) => ({
  data: await setDepartmentActive(ctx, params.id, { version: body.version, active: true }),
}));
