// PUT /api/v1/account/push-subscriptions/:id: this device allows push (PS-1). The id is made by the page;
// the same again returns the subscription. 201 when it is new.
import { savePushSubscription } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

const body = z.object({
  endpoint: z.url().max(2000),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
});

export const PUT = route({ auth: 'session', params: idParams, body }, async ({ session, ctx, params, body }) => {
  const saved = await savePushSubscription(ctx, session.sessionId, params.id, { endpoint: body.endpoint, ...body.keys });
  return { data: saved, status: saved.created ? 201 : 200 };
});
