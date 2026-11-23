// POST /api/v1/tasks/:id/complete: done: completed, or handed in for review when the task asks for one.
import { completeTask } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';
import { versionOnly } from '@/server/task-schemas';

export const POST = route({ auth: 'session', params: idParams, body: versionOnly }, async ({ ctx, params, body }) => ({
  data: await completeTask(ctx, params.id, body),
}));
