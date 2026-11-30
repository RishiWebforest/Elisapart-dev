// PUT /api/v1/legal-holds/:id: a hold on categories, a hotel or all, a period, with a reason (RT-3, D-11).
import { setHold } from '@elisapart/core';
import { z } from 'zod';
import { day } from '@/server/admin-schemas';
import { newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

const body = z.object({
  unitId: z.uuid().nullable(),
  categories: z
    .array(
      z
        .string()
        .regex(/^[a-z][a-z0-9-]*$/)
        .max(40),
    )
    .max(20),
  periodFrom: day,
  periodTo: day,
  reason: z.string().max(500),
  until: day.nullable(),
});

export const PUT = route({ auth: 'session', params: newIdParams, body }, async ({ ctx, params, body }) => ({
  data: await setHold(ctx, params.id, body),
  status: 201,
}));
