// GET /api/v1/audit: the audit search (slice 2d, SA-13; AU-1, AU-2). The Super Admin searches every
// hotel and the entries without a hotel; a hotel director the hotels where he holds the audit right.
import { searchAudit } from '@elisapart/core';
import { route } from '@/server/route';
import { auditQuery } from './query';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', query: auditQuery }, async ({ ctx, query }) => {
  const { cursor, ...filters } = query;
  const { nextCursor, ...page } = await searchAudit(ctx, filters, cursor);
  return { data: page, meta: { nextCursor } };
});
