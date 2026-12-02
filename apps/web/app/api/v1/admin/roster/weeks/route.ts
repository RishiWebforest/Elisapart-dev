// GET /api/v1/admin/roster/weeks (step 5, part 1; ADM-02): a hotel's roster week with its draft shifts, the
// people of the hotel, its models and areas. The department narrows the view; a department head sees only theirs.
import { rosterWeek } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({
  unitId: z.uuid(),
  weekStart: z.iso.date(),
  departmentId: z.uuid().optional(),
});

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => ({
  data: await rosterWeek(ctx, query.unitId, query.weekStart, { departmentId: query.departmentId ?? null }),
}));
