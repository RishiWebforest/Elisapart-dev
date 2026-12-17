// GET /api/v1/admin/time/live?unitId= (build step 6, part 2, T-30; ADM-07): the hotel's live board, for who holds
// `time.live_status_details_view` there for the whole hotel (decision 2).
import { liveBoardOf } from '@elisapart/core';
import { route } from '@/server/route';
import { unitQuery } from '@/server/time-schemas';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', query: unitQuery }, async ({ ctx, query }) => ({ data: await liveBoardOf(ctx, query.unitId) }));
