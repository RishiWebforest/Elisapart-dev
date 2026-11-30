// GET /api/v1/retention/due: the records whose retention period has ended (SA-15; RT-4, RT-5).
import { retentionDue } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({
  category: z
    .string()
    .regex(/^[a-z][a-z0-9-]*$/)
    .max(40)
    .optional(),
  state: z.enum(['DUE', 'ON_HOLD', 'KEPT']).optional(),
  page: z.coerce.number().int().min(1).max(10_000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => {
  const { items, pagination } = await retentionDue(ctx, query);
  return { data: items, meta: { pagination } };
});
