// POST /api/v1/admin/employees/:id/onboarding/finish (step 3, part 3, ON-2): only when every item is done or does not apply.
import { finishOnboarding } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { version } from '@/server/hr-schemas';
import { route } from '@/server/route';

export const POST = route({ auth: 'session', params: idParams, body: z.object({ version }) }, async ({ ctx, params, body }) => ({
  data: await finishOnboarding(ctx, params.id, body),
}));
