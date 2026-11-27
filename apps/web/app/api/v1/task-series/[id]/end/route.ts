// POST /api/v1/task-series/:id/end: no more occurrences; those made stay (RC-4).
import { endSeries } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';
import { versionOnly } from '@/server/task-schemas';

export const POST = route({ auth: 'session', params: idParams, body: versionOnly }, async ({ ctx, params, body }) => ({
  data: await endSeries(ctx, params.id, body.version),
}));
