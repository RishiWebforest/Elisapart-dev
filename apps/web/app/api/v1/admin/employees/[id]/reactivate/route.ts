// POST /api/v1/admin/employees/:id/reactivate (review 05 fixes, decision 7): a deactivated employee comes
// back, by the Super Admin, with a reason.
import { reactivateEmployee } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { version } from '@/server/hr-schemas';
import { route } from '@/server/route';

const body = z.object({ version, reason: z.string().trim().min(1).max(500) });

export const POST = route({ auth: 'session', params: idParams, body }, async ({ ctx, params, body }) => ({
  data: await reactivateEmployee(ctx, params.id, body),
}));
