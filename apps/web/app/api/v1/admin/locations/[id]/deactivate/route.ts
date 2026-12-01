// POST /api/v1/admin/locations/:id/deactivate (step 4, LC-3): out of use or back in use; never deleted.
import { setLocationActive } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { version } from '@/server/hr-schemas';
import { route } from '@/server/route';

export const POST = route({ auth: 'session', params: idParams, body: z.object({ version }) }, async ({ ctx, params, body }) => ({
  data: await setLocationActive(ctx, params.id, { version: body.version, active: false }),
}));
