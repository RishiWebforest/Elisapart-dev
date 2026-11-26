// POST /api/v1/master-values/:id/review: Central decides on a hotel's local value, with a reason: merge
// it into a central value, keep it local, or adopt it as a central value (rule MD-7).
import { reviewMasterValue } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { version } from '@/server/masterdata-schemas';
import { route } from '@/server/route';

const body = z.object({
  version,
  outcome: z.enum(['MERGE', 'KEEP_LOCAL', 'ADOPT_CENTRAL']),
  mergeIntoId: z.uuid().nullable().optional(),
  // An empty reason reaches the rule, which names the field.
  note: z.string().max(500).default(''),
});

export const POST = route({ auth: 'session', params: idParams, body }, async ({ ctx, params, body }) => ({
  data: await reviewMasterValue(ctx, params.id, body),
}));
