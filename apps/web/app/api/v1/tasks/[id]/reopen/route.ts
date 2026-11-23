// POST /api/v1/tasks/:id/reopen: a completed task goes back to in progress, with a reason.
import { reopenTask } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';
import { withReason } from '@/server/task-schemas';

export const POST = route({ auth: 'session', params: idParams, body: withReason }, async ({ ctx, params, body }) => ({
  data: await reopenTask(ctx, params.id, body),
}));
