// POST /api/v1/admin/users/:id/reactivate: bring a deactivated account back (U-4).
import { reactivateAccount } from '@elisapart/core';
import { z } from 'zod';
import { reason } from '@/server/admin-schemas';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

const body = z.object({ reason });

export const POST = route({ auth: 'session', params: idParams, body }, async ({ ctx, params, body, client }) => ({
  data: await reactivateAccount(ctx, params.id, body, client),
}));
