// POST /api/v1/admin/users/:id/deactivate: deactivate an account at once; its sessions end (U-4).
import { deactivateAccount } from '@elisapart/core';
import { z } from 'zod';
import { reason } from '@/server/admin-schemas';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

const body = z.object({ reason });

export const POST = route({ auth: 'session', params: idParams, body }, async ({ ctx, params, body, client }) => ({
  data: await deactivateAccount(ctx, params.id, body, client),
}));
