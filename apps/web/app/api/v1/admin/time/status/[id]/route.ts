// PUT /api/v1/admin/time/status/:id (build step 6, part 2, T-14; ADM-07 "Status manuell setzen"): who holds
// `time.status_set_manual` in the hotel sets a status for someone in service there, under the id the page made
// (X-19).
import { setStatusFor } from '@elisapart/core';
import { newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';
import { statusForBody, statusInput } from '@/server/time-schemas';

export const PUT = route({ auth: 'session', params: newIdParams, body: statusForBody }, async ({ ctx, params, body }) => ({
  data: await setStatusFor(ctx, params.id, statusInput(body)),
}));
