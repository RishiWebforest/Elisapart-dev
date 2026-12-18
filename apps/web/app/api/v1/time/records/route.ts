// GET /api/v1/time/records?month= (build step 6, part 3, T-37; EMP-05 "Meine Zeiten"): the person's own month in every
// hotel where they see their records.
import { myRecords } from '@elisapart/core';
import { route } from '@/server/route';
import { monthQuery } from '@/server/time-schemas';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', query: monthQuery }, async ({ ctx, query }) => ({ data: await myRecords(ctx, query.month) }));
