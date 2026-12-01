// POST /api/v1/account/return-summary/:id/acknowledge (step 3, part 3, RS-2): "Confirm".
import { acknowledgeReturnSummary } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const POST = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => {
  await acknowledgeReturnSummary(ctx, params.id);
  return { data: null };
});
