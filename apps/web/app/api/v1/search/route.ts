// GET /api/v1/search: one search over what the reader may open (COM-06; SE-1 to SE-10).
import { search, SEARCH_KINDS, SEARCH_STATES } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({
  q: z.string().max(200),
  unit: z.uuid().optional(),
  kind: z.enum(SEARCH_KINDS as unknown as [string, ...string[]]).optional(),
  from: z.string().max(10).optional(),
  to: z.string().max(10).optional(),
  state: z.enum(SEARCH_STATES).optional(),
  cursor: z.string().max(10).optional(),
});

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => {
  const { items, nextCursor, ...rest } = await search(ctx, query as Parameters<typeof search>[1]);
  return { data: { items, ...rest }, meta: { nextCursor } };
});
