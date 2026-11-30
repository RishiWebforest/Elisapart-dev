// PUT /api/v1/retention/periods/:category: a new period in years from a day (SA-15; RT-1, RT-2).
import { setRetentionPeriod } from '@elisapart/core';
import { z } from 'zod';
import { day } from '@/server/admin-schemas';
import { route } from '@/server/route';

const params = z.object({
  category: z
    .string()
    .regex(/^[a-z][a-z0-9-]*$/)
    .max(40),
});
const body = z.object({ years: z.number().int().min(1).max(30), effectiveFrom: day });

export const PUT = route({ auth: 'session', params, body }, async ({ ctx, params, body }) => ({
  data: await setRetentionPeriod(ctx, params.category, body),
}));
