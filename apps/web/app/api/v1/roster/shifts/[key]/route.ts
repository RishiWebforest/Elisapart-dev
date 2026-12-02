// GET /api/v1/roster/shifts/:key (step 5, part 2; EMP-03): one of the reader's own shifts and its change.
import { myShift } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', params: z.object({ key: z.uuid() }) }, async ({ ctx, params }) => ({
  data: await myShift(ctx, params.key),
}));
