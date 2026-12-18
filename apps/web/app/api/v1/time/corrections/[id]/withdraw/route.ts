// POST /api/v1/time/corrections/:id/withdraw (build step 6, part 3, T-19; EMP-07): the person withdraws their own
// request until it is decided.
import { withdrawCorrection } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';
import { versionBody } from '@/server/time-schemas';

export const POST = route({ auth: 'session', params: idParams, body: versionBody }, async ({ ctx, params, body }) => ({
  data: await withdrawCorrection(ctx, params.id, body),
}));
