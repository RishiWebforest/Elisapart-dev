// GET /api/v1/admin/shift-models (step 5, part 1; ADM-05): the shift models of a hotel, central and its own.
import { listShiftModels } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({ unitId: z.uuid(), inactive: z.enum(['true', 'false']).optional() });

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => ({
  data: await listShiftModels(ctx, query.unitId, { inactive: query.inactive === 'true' }),
}));
