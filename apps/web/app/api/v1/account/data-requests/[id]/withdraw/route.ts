// POST /api/v1/account/data-requests/:id/withdraw: the person takes back their open request (DP-2).
import { withdrawMyRequest } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

const params = z.object({ id: z.uuid() });
const body = z.object({ version: z.number().int().min(1) });

export const POST = route({ auth: 'session', params, body }, async ({ ctx, params, body }) => ({
  data: await withdrawMyRequest(ctx, params.id, body.version),
}));
