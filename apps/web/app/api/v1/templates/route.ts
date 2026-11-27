// GET /api/v1/templates: the templates the person keeps (slice 2e, SA-09; TP-1): central ones with the
// central right, a hotel's own with the hotel right; filters kind, hotel, search, status; pages.
import { listTemplates, TEMPLATE_KINDS } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({
  kind: z.enum(TEMPLATE_KINDS).optional(),
  unit: z.string().max(64).optional(),
  q: z.string().max(100).optional(),
  status: z.enum(['active', 'inactive']).optional(),
  page: z.coerce.number().int().min(1).max(1_000_000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => {
  const { pagination, ...list } = await listTemplates(ctx, query);
  return { data: list, meta: { pagination } };
});
