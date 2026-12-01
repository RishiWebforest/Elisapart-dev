// POST /api/v1/admin/department-heads/:id/end (step 3, E-17): the head ends from a day.
import { endDepartmentHead } from '@elisapart/core';
import { z } from 'zod';
import { day } from '@/server/admin-schemas';
import { idParams } from '@/server/auth-schemas';
import { version } from '@/server/hr-schemas';
import { route } from '@/server/route';

export const POST = route(
  { auth: 'session', params: idParams, body: z.object({ version, effectiveTo: day }) },
  async ({ ctx, params, body }) => ({
    data: await endDepartmentHead(ctx, params.id, body),
  }),
);
