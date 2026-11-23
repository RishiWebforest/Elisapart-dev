// GET /api/v1/task-assignees?unitId=: the people a task of this hotel can be given to (COM-11, K-2).
import { listAssignees } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', query: z.object({ unitId: z.uuid() }) }, async ({ ctx, query }) => ({
  data: await listAssignees(ctx, query.unitId),
}));
