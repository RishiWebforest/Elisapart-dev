// POST /api/v1/admin/roster/publications/:id (step 5, part 2; ADM-04): publishes one or several weeks under the
// page's id (R-8; the same id again answers the versions made, X-19). Each week names the version it was read with.
import { publishWeeks } from '@elisapart/core';
import { z } from 'zod';
import { newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const body = z.object({
  unitId: z.uuid(),
  weeks: z
    .array(z.object({ weekId: z.uuid(), version: z.number().int().min(1) }))
    .min(1)
    .max(6),
  deadlineMode: z.enum(['BEFORE_SHIFT_START', 'HOURS_BEFORE_SHIFT']).optional(),
  deadlineHours: z.number().int().min(1).max(336).nullable().optional(),
});

export const POST = route({ auth: 'session', params: newIdParams, body }, async ({ ctx, params, body }) => ({
  data: await publishWeeks(ctx, params.id, body),
}));
