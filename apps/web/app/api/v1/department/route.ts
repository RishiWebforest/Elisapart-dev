// GET /api/v1/department (step 5, part 3; DH-01, decision 10): the departments the reader heads (or all of the
// hotel), today's and this week's published shifts, drafts waiting for comments, open confirmations.
import { departmentOverview } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', query: z.object({ unitId: z.uuid() }) }, async ({ ctx, query }) => ({
  data: await departmentOverview(ctx, query.unitId),
}));
