// GET /api/v1/locations (step 4, LC-7, OPS-42): the picker of a hotel's active apartments and areas, for
// everyone who works there; searched by number or name, in parts (PK-1).
import { pickLocations } from '@elisapart/core';
import { z } from 'zod';
import { pickQuery } from '@/server/pick-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({ ...pickQuery, unitId: z.uuid() });

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => {
  const page = await pickLocations(ctx, query.unitId, query);
  return { data: page.items, meta: { nextCursor: page.nextCursor } };
});
