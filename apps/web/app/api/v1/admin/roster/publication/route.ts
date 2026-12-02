// GET /api/v1/admin/roster/publication (step 5, part 2; ADM-04): what publishing these weeks would do, per person,
// and the hotel's deadline rule. `weeks` is a comma-separated list of Mondays.
import { publicationPreview } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({
  unitId: z.uuid(),
  weeks: z
    .string()
    .max(80)
    .transform((text) => text.split(',').filter(Boolean))
    .pipe(z.array(z.iso.date()).min(1).max(6)),
});

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => ({
  data: await publicationPreview(ctx, query.unitId, query.weeks),
}));
