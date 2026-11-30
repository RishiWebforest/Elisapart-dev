// POST /api/v1/system/test-error: fails on purpose, for who may see System status, to prove that a
// failure is kept, grouped and given its reference (SA-16 "Make a test error"; slice 2h).
import { systemStatus } from '@elisapart/core';
import { route } from '@/server/route';

export const POST = route({ auth: 'session' }, async ({ ctx }) => {
  // The right to see System status, as the page asks for it.
  await systemStatus(ctx);
  throw new Error('Test error made on System status');
});
