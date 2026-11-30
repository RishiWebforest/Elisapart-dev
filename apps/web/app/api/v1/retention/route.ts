// GET /api/v1/retention: the categories with their periods, the holds, the counts (SA-15; RT-1, RT-3).
import { retentionOverview } from '@elisapart/core';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session' }, async ({ ctx }) => ({ data: await retentionOverview(ctx) }));
