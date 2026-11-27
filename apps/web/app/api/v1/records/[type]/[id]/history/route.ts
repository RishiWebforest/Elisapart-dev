// GET /api/v1/records/:type/:id/history: the History panel of a record (slice 2d, COM-16; HI-1 to
// HI-3): newest first, 30 at a time ("load more" with the marker), filtered by one field.
import { recordHistoryPage } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const params = z.object({ type: z.string().regex(/^[A-Z][A-Za-z]{1,40}$/), id: z.string().max(64) });
const query = z.object({
  cursor: z.string().max(200).optional(),
  field: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9.]{0,63}$/)
    .optional(),
});

export const GET = route({ auth: 'session', params, query }, async ({ ctx, params, query }) => {
  const { nextCursor, ...page } = await recordHistoryPage(ctx, params.type, params.id, query);
  return { data: page, meta: { nextCursor } };
});
