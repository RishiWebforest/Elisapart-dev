// GET /api/v1/files/:id/askable?q=: up to eight people to ask for read and understood (slice 2d, AK-1):
// of the file's hotel, and able to open the file.
import { askable } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const params = z.object({ id: z.string().max(64) });
const query = z.object({ q: z.string().max(60).optional() });

export const GET = route({ auth: 'session', params, query }, async ({ ctx, params, query }) => ({
  data: await askable(ctx, params.id, query.q ?? null),
}));
