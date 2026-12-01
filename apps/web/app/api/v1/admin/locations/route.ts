// GET /api/v1/admin/locations (step 4, ADM-59): the apartments and areas of a hotel (LC-1).
import { listLocations } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({
  unitId: z.uuid(),
  kind: z.enum(['APARTMENT', 'AREA']).optional(),
  q: z.string().trim().max(100).optional(),
  showInactive: z.enum(['true', 'false']).optional(),
});

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => ({
  data: await listLocations(ctx, { ...query, showInactive: query.showInactive === 'true' }),
}));
