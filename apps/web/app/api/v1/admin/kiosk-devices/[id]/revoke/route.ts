// POST /api/v1/admin/kiosk-devices/:id/revoke (build step 6, T-2; ADM-18): the phone stops at its next request.
import { revokeKioskDevice } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { version } from '@/server/hr-schemas';
import { route } from '@/server/route';

const body = z.object({ version });

export const POST = route({ auth: 'session', params: idParams, body }, async ({ ctx, params, body }) => ({
  data: { device: await revokeKioskDevice(ctx, params.id, body) },
}));
