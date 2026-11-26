// POST /api/v1/notifications/:id/read: opening a message marks it read (NT-8). Another person's
// message is "not found".
import { markNotificationRead } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const POST = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({
  data: await markNotificationRead(ctx, params.id),
}));
