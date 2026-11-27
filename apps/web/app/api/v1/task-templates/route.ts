// GET /api/v1/task-templates?unitId=&kind=: the templates "New task" offers in a hotel (TK-1, COM-11).
import { taskTemplates } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({ unitId: z.uuid(), kind: z.enum(['TASK', 'CHECKLIST']).optional() });

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => ({
  data: await taskTemplates(ctx, query.unitId, query.kind),
}));
