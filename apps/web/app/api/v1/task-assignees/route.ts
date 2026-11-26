// GET /api/v1/task-assignees?unitId=: the people a task of this hotel can be given to (COM-11, K-2),
// searched by name and in parts (picker COM-30, rule PK-1).
import { listAssignees } from '@elisapart/core';
import { z } from 'zod';
import { pickQuery } from '@/server/pick-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({ unitId: z.uuid(), ...pickQuery });

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => {
  const { items, nextCursor } = await listAssignees(ctx, query.unitId, query);
  return { data: items, meta: { nextCursor } };
});
