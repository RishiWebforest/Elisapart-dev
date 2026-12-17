// POST /api/v1/kiosk/actions/:clientEventId (build step 6, T-7 to T-11; KIO-02): a button on the reception phone, under
// the id the phone made when it was pressed. The same id twice is one press (X-19).
import { clock } from '@elisapart/core';
import { z } from 'zod';
import { newId } from '@/server/auth-schemas';
import { actionBody } from '@/server/kiosk-schemas';
import { kioskRoute } from '@/server/route';

const params = z.object({ clientEventId: newId });

export const POST = kioskRoute({ params, body: actionBody }, async ({ kiosk, params, body }) => ({
  data: await clock(kiosk, params.clientEventId, {
    ticket: body.ticket,
    action: body.action,
    deviceRecordedAt: body.deviceRecordedAt ? new Date(body.deviceRecordedAt) : null,
  }),
}));
