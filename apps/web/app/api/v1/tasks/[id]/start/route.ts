// POST /api/v1/tasks/:id/start: open → in progress, by the responsible person.
import { startTask } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';
import { versionOnly } from '@/server/task-schemas';

export const POST = route({ auth: 'session', params: idParams, body: versionOnly }, async ({ ctx, params, body }) => ({
  data: await startTask(ctx, params.id, body),
}));
