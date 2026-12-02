// POST /api/v1/roster/changes/:id/acknowledge (step 5, part 2; EMP-03, R-12): the person confirms their own shift
// change; twice answers the confirmation made.
import { acknowledgeShiftChange } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const POST = route({ auth: 'session', params: idParams, body: z.object({}).optional() }, async ({ ctx, params }) => ({
  data: await acknowledgeShiftChange(ctx, params.id),
}));
