// POST /api/v1/admin/fixed-substitutes/:id/end (step 3, part 3, RE-1): the fixed substitute ends from a day.
import { endFixedSubstitute } from '@elisapart/core';
import { z } from 'zod';
import { day } from '@/server/admin-schemas';
import { idParams } from '@/server/auth-schemas';
import { version } from '@/server/hr-schemas';
import { route } from '@/server/route';

export const POST = route(
  { auth: 'session', params: idParams, body: z.object({ version, validTo: day }) },
  async ({ ctx, params, body }) => {
    await endFixedSubstitute(ctx, params.id, body);
    return { data: null };
  },
);
