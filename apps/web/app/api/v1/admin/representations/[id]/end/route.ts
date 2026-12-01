// POST /api/v1/admin/representations/:id/end (step 3, part 3, RE-2): ends a representation early (or cancels one not started).
import { endRepresentation } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { version } from '@/server/hr-schemas';
import { route } from '@/server/route';

export const POST = route({ auth: 'session', params: idParams, body: z.object({ version }) }, async ({ ctx, params, body }) => {
  await endRepresentation(ctx, params.id, body);
  return { data: null };
});
