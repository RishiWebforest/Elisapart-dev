// PUT /api/v1/admin/units/:id/departments/:did: switches a department on or off for one hotel (E-7).
import { setUnitDepartment } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

const params = z.object({ id: z.uuid(), did: z.uuid() });

export const PUT = route({ auth: 'session', params, body: z.object({ active: z.boolean() }) }, async ({ ctx, params, body }) => ({
  data: await setUnitDepartment(ctx, params.id, params.did, body.active),
}));
