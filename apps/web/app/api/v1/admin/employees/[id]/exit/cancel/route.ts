// POST /api/v1/admin/employees/:id/exit/cancel: takes a scheduled exit back.
import { cancelExit } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { version } from '@/server/hr-schemas';
import { route } from '@/server/route';

export const POST = route({ auth: 'session', params: idParams, body: z.object({ version }) }, async ({ ctx, params, body }) => ({
  data: await cancelExit(ctx, params.id, body),
}));
