// POST /api/v1/tasks/:id/review: the reviewer approves the task or sends it back with a comment (K-4).
import { reviewTask } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';
import { version } from '@/server/task-schemas';

const body = z.object({ version, decision: z.enum(['APPROVE', 'RETURN']), comment: z.string().trim().max(500).nullable().optional() });

export const POST = route({ auth: 'session', params: idParams, body }, async ({ ctx, params, body }) => ({
  data: await reviewTask(ctx, params.id, body),
}));
