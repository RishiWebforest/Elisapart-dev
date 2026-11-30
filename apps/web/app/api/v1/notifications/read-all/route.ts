// POST /api/v1/notifications/read-all: "Mark all as read" (D-10, NT-12) for the messages up to `upTo`, the
// id of the newest one the screen had; one written later stays unread.
import { markAllNotificationsRead } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const POST = route({ auth: 'session', body: z.object({ upTo: z.uuid() }) }, async ({ ctx, body }) => ({
  data: await markAllNotificationsRead(ctx, body.upTo),
}));
