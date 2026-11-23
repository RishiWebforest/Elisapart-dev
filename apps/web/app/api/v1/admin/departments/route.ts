// GET /api/v1/admin/departments: the central list, and for one hotel which departments it has.
import { listDepartments } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', query: z.object({ unitId: z.uuid().optional() }) }, async ({ ctx, query }) => ({
  data: await listDepartments(ctx, query.unitId ?? null),
}));
