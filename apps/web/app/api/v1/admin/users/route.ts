// GET /api/v1/admin/users: the accounts the person may see, filtered and paged (SA-04).
import { listAccounts } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({
  filter: z.enum(['ALL', 'EXTERNAL', 'DEACTIVATED', 'SUPPORT']).optional(),
  roleId: z.uuid().optional(),
  unitId: z.uuid().optional(),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(10_000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => {
  const { accounts, pagination, ...rest } = await listAccounts(ctx, query);
  return { data: { accounts, ...rest }, meta: { pagination } };
});
