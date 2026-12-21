// PUT /api/v1/admin/time/deadline (build step 6, part 4, T-47, D-9; ADM-18): the hotel's confirmation deadline, only
// stricter than Central's, or back to Central's. From the next publication.
import { setHotelDeadline } from '@elisapart/core';
import { route } from '@/server/route';
import { deadlineBody } from '@/server/time-schemas';

export const PUT = route({ auth: 'session', body: deadlineBody }, async ({ ctx, body }) => ({
  data: { deadline: await setHotelDeadline(ctx, body as Parameters<typeof setHotelDeadline>[1]) },
}));
