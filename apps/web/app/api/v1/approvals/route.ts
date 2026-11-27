// GET /api/v1/approvals: what waits for the person's decision now, newest first, by kind (COM-13, AP-2).
import { APPROVAL_SOURCE_KEYS, listApprovals } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({
  source: z.enum(APPROVAL_SOURCE_KEYS as [string, ...string[]]).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => {
  const { items, nextCursor, ...rest } = await listApprovals(ctx, query);
  return { data: { items, ...rest }, meta: { nextCursor } };
});
