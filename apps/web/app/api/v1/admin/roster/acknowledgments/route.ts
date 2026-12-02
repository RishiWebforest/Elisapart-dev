// GET /api/v1/admin/roster/acknowledgments (step 5, part 2; ADM-06): the changes of a week that needed
// confirmation, with their state, for who follows confirmations in the hotel.
import { rosterAcknowledgments } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({
  unitId: z.uuid(),
  weekStart: z.iso.date(),
  filter: z.enum(['all', 'open', 'expired', 'confirmed']).optional(),
});

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => ({
  data: await rosterAcknowledgments(ctx, query.unitId, query.weekStart, query.filter ?? 'all'),
}));
