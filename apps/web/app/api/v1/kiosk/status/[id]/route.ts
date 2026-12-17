// POST /api/v1/kiosk/status/:id (build step 6, part 2, T-33; KIO-02 "Status setzen"): a status set on the reception
// phone after the PIN, with quick choices, under the id the phone made. The phone's key and a ticket; the phone's
// hotel only. The same id twice is one status (X-19).
import { setStatusAtKiosk } from '@elisapart/core';
import { newIdParams } from '@/server/auth-schemas';
import { kioskRoute } from '@/server/route';
import { kioskStatusBody } from '@/server/time-schemas';

export const POST = kioskRoute({ params: newIdParams, body: kioskStatusBody }, async ({ kiosk, params, body }) => ({
  data: await setStatusAtKiosk(kiosk, params.id, body),
}));
