// POST /api/v1/legal-holds/:id/lift: the hold ends, with a reason; what it kept is due again (RT-3).
import { liftHold } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

const body = z.object({ version: z.number().int().min(1), reason: z.string().max(500) });

export const POST = route({ auth: 'session', params: idParams, body }, async ({ ctx, params, body }) => ({
  data: await liftHold(ctx, params.id, body),
}));
