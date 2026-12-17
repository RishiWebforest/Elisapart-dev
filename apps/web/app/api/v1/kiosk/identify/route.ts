// POST /api/v1/kiosk/identify (build step 6, T-4 to T-6; KIO-01): the PIN typed on the reception phone. Answers the
// person's name, department, planned shift and state, with a ticket for the buttons that runs out when the phone
// returns to its pad. A wrong PIN counts on the phone; after too many the pad pauses (429).
import { identify } from '@elisapart/core';
import { pinBody } from '@/server/kiosk-schemas';
import { kioskRoute } from '@/server/route';

export const POST = kioskRoute({ body: pinBody }, async ({ kiosk, body }) => ({ data: await identify(kiosk, body.pin) }));
