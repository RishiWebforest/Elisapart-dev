// PUT /api/v1/admin/kiosk-devices/:id (build step 6, T-2; ADM-18): a phone's name, idle return and language; part 4
// (D-7): its offline buffer on or off.
import { updateKioskDevice } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { version } from '@/server/hr-schemas';
import { deviceSettings } from '@/server/kiosk-schemas';
import { route } from '@/server/route';

const body = z.object({ ...deviceSettings, offlineEnabled: z.boolean().optional(), version });

export const PUT = route({ auth: 'session', params: idParams, body }, async ({ ctx, params, body }) => ({
  data: { device: await updateKioskDevice(ctx, params.id, body) },
}));
