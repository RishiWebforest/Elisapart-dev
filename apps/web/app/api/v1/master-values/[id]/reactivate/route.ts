// POST /api/v1/master-values/:id/reactivate: the value is offered for new records again (rule MD-5).
import { reactivateMasterValue } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { version } from '@/server/masterdata-schemas';
import { route } from '@/server/route';

export const POST = route({ auth: 'session', params: idParams, body: z.object({ version }) }, async ({ ctx, params, body }) => ({
  data: await reactivateMasterValue(ctx, params.id, body),
}));
