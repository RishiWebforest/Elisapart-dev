// POST /api/v1/admin/roster/model-applications/:id (step 5, part 3; ADM-05 "Apply to drafts", R-14): a changed model's
// times to the chosen draft shifts, under the page's id (X-19).
import { applyShiftModel } from '@elisapart/core';
import { z } from 'zod';
import { newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const body = z.object({ unitId: z.uuid(), valueId: z.uuid(), shiftIds: z.array(z.uuid()).min(1).max(500) });

export const POST = route({ auth: 'session', params: newIdParams, body }, async ({ ctx, params, body }) => ({
  data: await applyShiftModel(ctx, params.id, body),
}));
