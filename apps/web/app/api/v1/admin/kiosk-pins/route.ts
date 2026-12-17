// GET /api/v1/admin/kiosk-pins?unitId= (build step 6, T-3; ADM-18's PIN card): the hotel's people, each with whether a
// clock-in PIN is active and since when (never the PIN).
import { listPinStates } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({ unitId: z.uuid() });

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => ({
  data: await listPinStates(ctx, query.unitId),
}));
