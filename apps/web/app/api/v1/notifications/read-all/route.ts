// POST /api/v1/notifications/read-all: "Mark all as read" (D-10) for the messages up to `before`, the
// newest one the screen showed; one that arrived later stays unread.
import { markAllNotificationsRead } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const POST = route({ auth: 'session', body: z.object({ before: z.iso.datetime({ offset: true }) }) }, async ({ ctx, body }) => ({
  data: await markAllNotificationsRead(ctx, new Date(body.before)),
}));
