// GET /api/v1/admin/kiosk-devices?unitId= (build step 6, T-2; ADM-18): the hotel's reception phones, replaced and
// revoked ones included.
import { listKioskDevices } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({ unitId: z.uuid() });

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => ({
  data: { devices: await listKioskDevices(ctx, query.unitId) },
}));
