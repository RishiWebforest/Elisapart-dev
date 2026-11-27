// /api/v1/tasks/:id: one task (COM-10). PUT creates it under a client id (a retry returns the task);
// PATCH changes title, description, due date or responsible person (version required); a field that
// is left out stays as it is, one sent as null is removed (K-6). Slice 2e: from a template, proof, compliance.
import { createTask, getTask, updateTask } from '@elisapart/core';
import { z } from 'zod';
import { idParams, newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';
import { taskFields, version } from '@/server/task-schemas';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({ data: await getTask(ctx, params.id) }));

const create = z.object({
  ...taskFields,
  unitId: z.uuid(),
  reviewRequired: z.boolean().optional(),
  reviewerUserId: z.uuid().nullable().optional(),
  // Slice 2e (TK-1, TK-2, TK-4).
  templateId: z.uuid().nullable().optional(),
  proofRequired: z.boolean().optional(),
  compliance: z.boolean().optional(),
});

export const PUT = route({ auth: 'session', params: newIdParams, body: create }, async ({ ctx, params, body }) => ({
  data: await createTask(ctx, params.id, body),
  status: 201,
}));

export const PATCH = route(
  {
    auth: 'session',
    params: idParams,
    body: z.object({ ...taskFields, title: taskFields.title.optional(), assigneeUserId: taskFields.assigneeUserId.optional(), version }),
  },
  async ({ ctx, params, body }) => ({
    data: await updateTask(ctx, params.id, body),
  }),
);
