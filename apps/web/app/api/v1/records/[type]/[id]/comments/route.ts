// GET /api/v1/records/:type/:id/comments: the comments of a record (slice 2d, COM-15; CM-1), newest
// first, 30 at a time ("load more" with the marker), with what the reader may do.
import { recordComments } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const params = z.object({ type: z.string().regex(/^[A-Z][A-Za-z]{1,40}$/), id: z.string().max(64) });
const query = z.object({ cursor: z.string().max(200).optional() });

export const GET = route({ auth: 'session', params, query }, async ({ ctx, params, query }) => {
  const { nextCursor, ...page } = await recordComments(ctx, params.type, params.id, query.cursor);
  return { data: page, meta: { nextCursor } };
});
