// GET /api/v1/problem-reports: the problem reports by state, for system administration (SA-16; PB-1, PB-2).
import { listProblemReports } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({
  state: z.enum(['OPEN', 'IN_PROGRESS', 'COMPLETED']).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => ({ data: await listProblemReports(ctx, query) }));
