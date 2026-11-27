// GET /api/v1/archive: closed records the reader may open (COM-24; AR-2, AR-3).
import { ARCHIVE_KINDS, listArchive } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({
  kind: z.enum(ARCHIVE_KINDS).optional(),
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  q: z.string().max(100).optional(),
  page: z.coerce.number().int().min(1).max(10_000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => {
  const { items, pagination, ...rest } = await listArchive(ctx, query);
  return { data: { items, ...rest }, meta: { pagination } };
});
