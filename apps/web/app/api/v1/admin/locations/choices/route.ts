// GET /api/v1/admin/locations/choices (review 05 fixes, F-37): what the sheet of ADM-59 offers, read with
// the page's own right: the people who work in the hotel (searched by name or e-mail, a part at a time) and its departments.
import { locationChoices } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({
  unitId: z.uuid(),
  q: z.string().trim().max(100).optional(),
  cursor: z.string().max(400).optional(),
});

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => ({
  data: await locationChoices(ctx, query.unitId, query.q ?? null, query.cursor ?? null),
}));
