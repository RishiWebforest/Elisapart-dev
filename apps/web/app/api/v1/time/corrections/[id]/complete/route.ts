// POST /api/v1/time/corrections/:id/complete (build step 6, part 3, T-35; EMP-06 "auto-created"): the person completes
// an automatic request with a time and a reason, once.
import { completeCorrection } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';
import { completeBody } from '@/server/time-schemas';

export const POST = route({ auth: 'session', params: idParams, body: completeBody }, async ({ ctx, params, body }) => ({
  data: await completeCorrection(ctx, params.id, body),
}));
