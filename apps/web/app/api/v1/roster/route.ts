// GET /api/v1/roster (step 5, part 2; EMP-02): the latest published version of a week of a hotel where the reader
// may read the roster; their own shifts with the note, colleagues' without (R-2, R-20).
import { myRoster } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({ weekStart: z.iso.date(), unitId: z.uuid().optional() });

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => ({
  data: await myRoster(ctx, { weekStart: query.weekStart, unitId: query.unitId ?? null }),
}));
