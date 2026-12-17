// PUT /api/v1/time/status/:id (build step 6, part 2, T-13; EMP-04): the person sets their own status, out of house or
// temporary, under the id the page made, while in service. A new status ends the one before. The same id twice is
// one status (X-19).
import { setStatus } from '@elisapart/core';
import { newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';
import { statusBody, statusInput } from '@/server/time-schemas';

export const PUT = route({ auth: 'session', params: newIdParams, body: statusBody }, async ({ ctx, params, body }) => ({
  data: await setStatus(ctx, params.id, statusInput(body)),
}));
