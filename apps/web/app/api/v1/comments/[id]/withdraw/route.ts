// POST /api/v1/comments/:id/withdraw (slice 2d, CM-4): its author at any time; who manages the record
// with a reason. The text is hidden from everyone; the history keeps it. One-way.
import { withdrawComment } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const params = z.object({ id: z.string().max(64) });
const body = z.object({ reason: z.string().max(500).nullable().optional() });

export const POST = route({ auth: 'session', params, body }, async ({ ctx, params, body }) => ({
  data: await withdrawComment(ctx, params.id, body),
}));
