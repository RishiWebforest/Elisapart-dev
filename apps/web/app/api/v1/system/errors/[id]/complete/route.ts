// POST /api/v1/system/errors/:id/complete (SA-16; ER-7). The same error again reopens a completed group by itself.
import { setErrorGroupState } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const POST = route(
  { auth: 'session', params: z.object({ id: z.uuid() }), body: z.object({ version: z.number().int().min(1) }) },
  async ({ ctx, params, body }) => ({ data: await setErrorGroupState(ctx, params.id, { version: body.version, state: 'COMPLETED' }) }),
);
