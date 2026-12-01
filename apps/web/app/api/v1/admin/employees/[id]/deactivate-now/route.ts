// POST /api/v1/admin/employees/:id/deactivate-now (step 3, part 3, OF-4): the Super Admin deactivates at once, with a reason.
import { deactivateNow } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { version } from '@/server/hr-schemas';
import { route } from '@/server/route';

const body = z.object({ version, reason: z.string().trim().min(1).max(500) });

export const POST = route({ auth: 'session', params: idParams, body }, async ({ ctx, params, body }) => ({
  data: await deactivateNow(ctx, params.id, body),
}));
