// POST /api/v1/admin/roles/:id/reactivate: a deactivated custom role can be assigned again.
import { reactivateRole } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const POST = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({
  data: await reactivateRole(ctx, params.id),
}));
