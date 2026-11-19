// POST /api/v1/admin/support-grants/:id/end: ends support access now; the support account is signed
// out at once (rule P-4).
import { endSupportAccess } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const POST = route({ auth: 'session', params: idParams }, async ({ ctx, params, client }) => ({
  data: await endSupportAccess(ctx, params.id, client),
}));
