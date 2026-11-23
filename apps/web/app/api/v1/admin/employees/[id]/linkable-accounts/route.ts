// GET /api/v1/admin/employees/:id/linkable-accounts: internal accounts without an employee yet.
import { listLinkableAccounts } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({
  data: await listLinkableAccounts(ctx, params.id),
}));
