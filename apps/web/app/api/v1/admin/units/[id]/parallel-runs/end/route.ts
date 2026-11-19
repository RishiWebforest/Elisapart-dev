// POST /api/v1/admin/units/:id/parallel-runs/end: end a module row's parallel run, with a reason (M-21).
import { endParallelRuns } from '@elisapart/core';
import { z } from 'zod';
import { day, reason } from '@/server/admin-schemas';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

const body = z.object({ runIds: z.array(z.uuid()).min(1).max(10), endedOn: day, reason });

export const POST = route({ auth: 'session', params: idParams, body }, async ({ ctx, params, body }) => ({
  data: await endParallelRuns(ctx, params.id, body),
}));
