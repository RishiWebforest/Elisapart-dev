// POST /api/v1/admin/roles/:id/deactivate: a custom role takes no new people (G-20).
import { deactivateRole } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const POST = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({
  data: await deactivateRole(ctx, params.id),
}));
