// POST /api/v1/account/representations/:id/tasks/:taskId/take-over (step 3, part 3, RE-4): the substitute takes over a task.
import { takeOverTask } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

const params = z.object({ id: z.uuid(), taskId: z.uuid() });

export const POST = route({ auth: 'session', params }, async ({ ctx, params }) => {
  await takeOverTask(ctx, params.id, params.taskId);
  return { data: null };
});
