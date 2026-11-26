// GET /api/v1/admin/employees/:id/linkable-accounts: internal accounts without an employee yet,
// searched by name or address and in parts (picker COM-30, rule PK-1).
import { listLinkableAccounts } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { pickQuery } from '@/server/pick-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', params: idParams, query: z.object(pickQuery) }, async ({ ctx, params, query }) => {
  const { items, nextCursor } = await listLinkableAccounts(ctx, params.id, query);
  return { data: items, meta: { nextCursor } };
});
