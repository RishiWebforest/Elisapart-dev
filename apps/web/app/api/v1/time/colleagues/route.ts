// GET /api/v1/time/colleagues?unitId= (build step 6, part 2, T-15; EMP-08): who is in service in the hotel, with
// status, since when and where; the out-of-house note only where the reader may see it; when nobody is in, the next
// shift today.
import { colleaguesOf } from '@elisapart/core';
import { route } from '@/server/route';
import { unitQuery } from '@/server/time-schemas';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', query: unitQuery }, async ({ ctx, query }) => ({
  data: await colleaguesOf(ctx, query.unitId),
}));
