// POST /api/v1/retention/due/:id/keep: a due record kept longer, until a day, with a reason (RT-5).
import { keepLonger } from '@elisapart/core';
import { z } from 'zod';
import { day } from '@/server/admin-schemas';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

const body = z.object({ version: z.number().int().min(1), reason: z.string().max(500), until: day });

export const POST = route({ auth: 'session', params: idParams, body }, async ({ ctx, params, body }) => ({
  data: await keepLonger(ctx, params.id, body),
}));
