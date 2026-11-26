// GET /api/v1/master-lists/:key/values: the values of one list, central and the hotel's own, filtered,
// sorted and paged (SA-08, ADM-79).
import { listMasterValues, MASTER_VALUE_STATUSES } from '@elisapart/core';
import { z } from 'zod';
import { listKey } from '@/server/masterdata-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({
  unitId: z.uuid().optional(),
  status: z.enum(MASTER_VALUE_STATUSES).optional(),
  q: z.string().trim().max(100).optional(),
  // LS-1: one of the list's columns, `-` in front for descending; core refuses anything else.
  sort: z.string().max(30).optional(),
  page: z.coerce.number().int().min(1).max(10_000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const GET = route({ auth: 'session', params: z.object({ key: listKey }), query }, async ({ ctx, params, query }) => {
  const { items, pagination, ...rest } = await listMasterValues(ctx, params.key, query);
  return { data: { items, ...rest }, meta: { pagination } };
});
