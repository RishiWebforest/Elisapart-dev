// GET /api/v1/kiosk/offline-list (build step 6, part 4, T-25; KIO-01 offline): the reception phone's list for the time
// the network is down: who works today or tomorrow, each with a check value of their PIN made for this phone and their
// state, with the phone's salt and settings. The buffer switched off answers 409.
import { offlineListFor } from '@elisapart/core';
import { kioskRoute } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = kioskRoute({}, async ({ kiosk }) => ({ data: await offlineListFor(kiosk) }));
