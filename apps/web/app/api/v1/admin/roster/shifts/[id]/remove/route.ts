// POST /api/v1/admin/roster/shifts/:id/remove (step 5, part 1; ADM-03): deletes a draft shift read with this version.
import { removeShift } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { version } from '@/server/hr-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const POST = route({ auth: 'session', params: idParams, body: z.object({ version }) }, async ({ ctx, params, body }) => ({
  data: await removeShift(ctx, params.id, body),
}));
