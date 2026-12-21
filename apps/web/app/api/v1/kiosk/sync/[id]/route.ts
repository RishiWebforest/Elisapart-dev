// POST /api/v1/kiosk/sync/:id (build step 6, part 4, T-26; review 11 P4-1 to P4-6): the presses the phone kept
// offline, under the batch id it made. Answers each press as applied or as a conflict (a conflict opens a correction).
// The same batch again answers the same (X-19).
import { syncOffline } from '@elisapart/core';
import { newIdParams } from '@/server/auth-schemas';
import { syncBody } from '@/server/kiosk-schemas';
import { kioskRoute } from '@/server/route';

export const POST = kioskRoute({ params: newIdParams, body: syncBody }, async ({ kiosk, params, body }) => ({
  data: await syncOffline(kiosk, params.id, {
    sentAt: new Date(body.sentAt),
    events: body.events.map((e) => ({ ...e, deviceRecordedAt: new Date(e.deviceRecordedAt) })),
  }),
}));
