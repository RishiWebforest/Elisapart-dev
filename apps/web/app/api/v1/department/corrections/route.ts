// GET /api/v1/department/corrections?unitId&month (build step 6, part 3, T-40; DH-04): a head's queue, the corrections
// of the departments they decide; their own request is listed and never decidable.
import { departmentCorrections } from '@elisapart/core';
import { route } from '@/server/route';
import { departmentQuery } from '@/server/time-schemas';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', query: departmentQuery }, async ({ ctx, query }) => ({
  data: await departmentCorrections(ctx, query.unitId, query.month),
}));
