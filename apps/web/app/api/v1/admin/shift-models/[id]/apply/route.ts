// GET /api/v1/admin/shift-models/:id/apply (step 5, part 3; ADM-05, R-14): the draft shifts a changed model may be
// applied to in a hotel (the change itself: POST admin/roster/model-applications/:id).
import { shiftModelApplyCandidates } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', params: idParams, query: z.object({ unitId: z.uuid() }) }, async ({ ctx, params, query }) => ({
  data: await shiftModelApplyCandidates(ctx, params.id, query.unitId),
}));
