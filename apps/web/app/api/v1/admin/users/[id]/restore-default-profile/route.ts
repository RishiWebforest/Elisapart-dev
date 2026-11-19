// POST /api/v1/admin/users/:id/restore-default-profile: every right given by hand ends now (G-12).
import { restoreDefaultProfile } from '@elisapart/core';
import { z } from 'zod';
import { reason } from '@/server/admin-schemas';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

const body = z.object({ reason, scopeUnitId: z.uuid().optional() });

export const POST = route({ auth: 'session', params: idParams, body }, async ({ ctx, params, body }) => ({
  data: await restoreDefaultProfile(ctx, params.id, body),
}));
