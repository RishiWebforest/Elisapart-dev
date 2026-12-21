// PUT /api/v1/admin/time/holidays/:id (build step 6, part 4, T-44; ADM-18): a hotel's own day. Without a version it is
// added under the id the page made (the same id twice is one day, X-19); with the version it is renamed or moved.
import { addHotelHoliday, updateHotelHoliday } from '@elisapart/core';
import { newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';
import { holidayBody } from '@/server/time-schemas';

export const PUT = route({ auth: 'session', params: newIdParams, body: holidayBody }, async ({ ctx, params, body }) => {
  const { version, unitId, ...day } = body;
  return {
    data: {
      holiday:
        version === undefined
          ? await addHotelHoliday(ctx, params.id, { unitId, ...day })
          : await updateHotelHoliday(ctx, params.id, { ...day, version }),
    },
  };
});
