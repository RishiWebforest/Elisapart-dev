// POST /api/v1/master-values/:id/deactivate: the value is no longer offered for new records and stays
// on old ones (rules MD-5, MD-6). `replacedById` names the value to use instead.
import { deactivateMasterValue } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { version } from '@/server/masterdata-schemas';
import { route } from '@/server/route';

export const POST = route(
  { auth: 'session', params: idParams, body: z.object({ version, replacedById: z.uuid().nullable().optional() }) },
  async ({ ctx, params, body }) => ({ data: await deactivateMasterValue(ctx, params.id, body) }),
);
