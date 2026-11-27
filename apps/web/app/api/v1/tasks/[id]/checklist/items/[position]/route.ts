// PATCH /api/v1/tasks/:id/checklist/items/:position: one answer, saved at once (CL-2 to CL-5).
import { answerItem } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';
import { itemAnswer } from '@/server/task-schemas';

const params = z.object({ id: z.uuid(), position: z.coerce.number().int().min(1).max(1000) });

export const PATCH = route({ auth: 'session', params, body: itemAnswer }, async ({ ctx, params, body }) => ({
  data: await answerItem(ctx, params.id, params.position, body),
}));
