// GET /api/v1/system/errors/:id: one error group with its latest occurrences and the problem reports
// about it (SA-16 "error detail").
import { errorGroupDetail } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', params: z.object({ id: z.uuid() }) }, async ({ ctx, params }) => ({
  data: await errorGroupDetail(ctx, params.id),
}));
