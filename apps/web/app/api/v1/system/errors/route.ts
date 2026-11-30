// GET /api/v1/system/errors: the error groups, open or completed, newest failure first (SA-16; ER-3, ER-9).
import { listErrorGroups } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({
  state: z.enum(['OPEN', 'COMPLETED']).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => ({ data: await listErrorGroups(ctx, query) }));
