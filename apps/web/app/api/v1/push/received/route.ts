// POST /api/v1/push/received: the service worker reports pushes as shown on the device (PS-2). Works on
// a locked session too: a phone in a pocket is usually locked.
import { markPushReceived } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

const body = z.object({ deliveryIds: z.array(z.uuid()).min(1).max(500) });

export const POST = route({ auth: 'session-any', body }, async ({ session, body }) => {
  await markPushReceived(session.userId, body.deliveryIds);
  return { data: null, status: 204 };
});
