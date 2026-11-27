// GET /api/v1/records/:type/:id/mentionable?q=: up to eight people to mention in a comment (slice 2d,
// CM-5): of the record's hotel, and able to open the record.
import { mentionable } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const params = z.object({ type: z.string().regex(/^[A-Z][A-Za-z]{1,40}$/), id: z.string().max(64) });
const query = z.object({ q: z.string().max(60).optional() });

export const GET = route({ auth: 'session', params, query }, async ({ ctx, params, query }) => ({
  data: await mentionable(ctx, params.type, params.id, query.q ?? null),
}));
