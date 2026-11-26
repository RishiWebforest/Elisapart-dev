// POST /api/v1/admin/notification-settings/test-push (SA-11): a test message to the admin's own Info
// Board and devices. 202: the worker sends it.
import { sendTestPush } from '@elisapart/core';
import { route } from '@/server/route';

export const POST = route({ auth: 'session' }, async ({ ctx }) => {
  await sendTestPush(ctx);
  return { data: { queued: true }, status: 202 };
});
