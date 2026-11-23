// POST /api/v1/tasks/:id/cancel: a task that is not completed is cancelled, with a reason.
import { cancelTask } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';
import { withReason } from '@/server/task-schemas';

export const POST = route({ auth: 'session', params: idParams, body: withReason }, async ({ ctx, params, body }) => ({
  data: await cancelTask(ctx, params.id, body),
}));
