// GET /api/v1/admin/view-as: the log of views, newest first.
// POST /api/v1/admin/view-as: starts a view as another person (SA-14; rules V-1, V-2, V-6). Needs a
// reason and a fresh identity check. It runs with the admin's own rights even if a view is running,
// so a second start answers 409 instead of the read-only refusal.
import { listViewLog, startViewAs } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({ cursor: z.uuid().optional(), limit: z.coerce.number().int().min(1).max(100).optional() });
// An empty reason reaches the rule (422 REASON_REQUIRED), as on the other screens.
const body = z.object({ targetUserId: z.uuid(), unitId: z.uuid().nullable().optional(), reason: z.string().max(500).default('') });

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => {
  const { log, nextCursor } = await listViewLog(ctx, query);
  return { data: log, meta: { nextCursor } };
});

export const POST = route({ auth: 'session', body, duringView: 'own' }, async ({ ctx, session, body, client }) => ({
  status: 201,
  data: await startViewAs(ctx, session, body, client),
}));
