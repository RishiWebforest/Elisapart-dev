// GET /api/v1/admin/time/records?unitId&month[&employeeId][&notesOnly] (build step 6, part 3, T-38; ADM-08): the hotel's
// month, for who sees all its records.
import { recordsOf } from '@elisapart/core';
import { route } from '@/server/route';
import { recordsQuery } from '@/server/time-schemas';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', query: recordsQuery }, async ({ ctx, query }) => ({
  data: await recordsOf(ctx, query.unitId, query.month, { employeeId: query.employeeId, notesOnly: query.notesOnly === 'true' }),
}));
