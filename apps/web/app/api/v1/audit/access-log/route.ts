// GET /api/v1/audit/access-log: who looked at sensitive data, when (slice 2d, SA-13; AU-4, HR-23).
// Central only; the person looked at never sees it.
import { searchAccessLog } from '@elisapart/core';
import { route } from '@/server/route';
import { accessQuery } from '../query';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', query: accessQuery }, async ({ ctx, query }) => {
  const { cursor, ...filters } = query;
  const { nextCursor, ...page } = await searchAccessLog(ctx, filters, cursor);
  return { data: page, meta: { nextCursor } };
});
