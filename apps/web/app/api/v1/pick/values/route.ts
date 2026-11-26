// GET /api/v1/pick/values?listKey=&unitId=: the values a record of one hotel can take (COM-30, rule
// PK-1): active central values and the hotel's own, searched on the server, in parts.
import { pickMasterValues } from '@elisapart/core';
import { z } from 'zod';
import { listKey } from '@/server/masterdata-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({
  listKey,
  unitId: z.uuid(),
  q: z.string().trim().max(100).optional(),
  cursor: z
    .string()
    .regex(/^\d{1,6}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => {
  const { items, nextCursor, hiddenDeactivated } = await pickMasterValues(ctx, query);
  return { data: items, meta: { nextCursor, hiddenDeactivated } };
});
