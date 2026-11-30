// GET /api/v1/saved-views?list=: the person's views of a list, the defaults that apply, which opens (COM-19, SV-4).
import { listViews, VIEW_LIST_KEYS } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({ list: z.enum(VIEW_LIST_KEYS as [string, ...string[]]), unit: z.uuid().optional() });

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => ({
  data: await listViews(ctx, query.list, query.unit ?? null),
}));
