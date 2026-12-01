// GET /api/v1/admin/employees/:id/substitute-candidates (step 3, part 3, RE-1): who works in the person's home hotel.
import { substituteCandidates } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({ q: z.string().trim().max(100).optional() });

export const GET = route({ auth: 'session', params: idParams, query }, async ({ ctx, params, query }) => ({
  data: await substituteCandidates(ctx, params.id, query.q ?? null),
}));
