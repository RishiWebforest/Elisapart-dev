// GET /api/v1/master-lists: the governed lists, with how many values each holds for the reader
// (SA-08, ADM-79). Central right, or the local one in the hotel asked for (rule MD-1).
import { listMasterLists } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', query: z.object({ unitId: z.uuid().optional() }) }, async ({ ctx, query }) => ({
  data: await listMasterLists(ctx, query.unitId ?? null),
}));
