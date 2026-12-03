// GET /api/v1/roster/comments (step 5, part 3; ADM-02, DH-02, R-17): the comments on a week's draft the reader may
// read: the admins every one, a department head those on their departments for the draft not published yet.
import { draftComments } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', query: z.object({ unitId: z.uuid(), weekStart: z.iso.date() }) }, async ({ ctx, query }) => ({
  data: await draftComments(ctx, query.unitId, query.weekStart),
}));
