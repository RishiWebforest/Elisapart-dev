// GET /api/v1/notifications: the person's Info Board (COM-07, slice 2b): unread mandatory messages
// pinned, then the rest newest first, in parts with a marker (rule LS-3).
import { infoBoard } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({ cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(100).optional() });

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => {
  const { nextCursor, ...board } = await infoBoard(ctx, query);
  return { data: board, meta: { nextCursor } };
});
