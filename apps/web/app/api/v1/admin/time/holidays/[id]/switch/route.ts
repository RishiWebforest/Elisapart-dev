// POST /api/v1/admin/time/holidays/:id/switch (build step 6, part 4, T-44; ADM-18): a hotel's own day switched off or
// on again, with the version. Never deleted.
import { switchHotelHoliday } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';
import { holidaySwitchBody } from '@/server/time-schemas';

export const POST = route({ auth: 'session', params: idParams, body: holidaySwitchBody }, async ({ ctx, params, body }) => ({
  data: { holiday: await switchHotelHoliday(ctx, params.id, body) },
}));
