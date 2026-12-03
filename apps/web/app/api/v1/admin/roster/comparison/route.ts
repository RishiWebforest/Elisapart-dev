// GET /api/v1/admin/roster/comparison (step 5, part 3; ADM-02 "Draft vs published"): what the draft changes against
// the latest published version.
import { draftAgainstPublished } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', query: z.object({ unitId: z.uuid(), weekStart: z.iso.date() }) }, async ({ ctx, query }) => ({
  data: await draftAgainstPublished(ctx, query.unitId, query.weekStart),
}));
