// GET /api/v1/admin/time/corrections?unitId&month[&state][&employeeId][&automaticOnly] (build step 6, part 3, T-40;
// ADM-09): the hotel's corrections, for who decides them for the whole hotel.
import { correctionsOf } from '@elisapart/core';
import { route } from '@/server/route';
import { correctionsQuery } from '@/server/time-schemas';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', query: correctionsQuery }, async ({ ctx, query }) => ({
  data: await correctionsOf(ctx, query.unitId, query.month, {
    state: query.state,
    employeeId: query.employeeId,
    automaticOnly: query.automaticOnly === 'true',
  }),
}));
