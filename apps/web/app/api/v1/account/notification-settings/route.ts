// /api/v1/account/notification-settings (COM-08, slice 2b): the person's push choice and group switches,
// the quiet period and this device's push state. A mandatory group cannot be switched off (NT-3).
import { changeNotificationSettings, notificationSettings } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const body = z.object({
  pushMode: z.enum(['IMMEDIATE', 'BUNDLED']).optional(),
  groups: z.record(z.string().max(40), z.boolean()).optional(),
});

export const GET = route({ auth: 'session' }, async ({ session, ctx }) => ({ data: await notificationSettings(ctx, session.sessionId) }));

export const PATCH = route({ auth: 'session', body }, async ({ session, ctx, body }) => ({
  data: await changeNotificationSettings(ctx, body, session.sessionId),
}));
