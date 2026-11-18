// GET /api/v1/admin/security-events: the security log, newest first, with a cursor (SA-07).
import { listSecurityEvents } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({
  userId: z.uuid().optional(),
  suspicious: z.enum(['true', 'false']).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => {
  const { events, nextCursor, hiddenFields } = await listSecurityEvents(ctx, {
    ...query,
    suspicious: query.suspicious === undefined ? undefined : query.suspicious === 'true',
  });
  return { data: events, meta: { nextCursor, hiddenFields } };
});
