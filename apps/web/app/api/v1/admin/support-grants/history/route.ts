// GET /api/v1/admin/support-grants/history: the next part of the history of support access, newest
// start first (SA-25, rule LS-3). `cursor` is the marker of the part before.
import { supportHistory } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({ cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(100).optional() });

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => {
  const { grants, nextCursor } = await supportHistory(ctx, query);
  return { data: grants, meta: { nextCursor } };
});
