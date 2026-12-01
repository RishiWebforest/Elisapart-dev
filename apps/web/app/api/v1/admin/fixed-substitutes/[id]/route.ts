// PUT /api/v1/admin/fixed-substitutes/:id (step 3, part 3, RE-1): a person's fixed substitute from a day.
import { setFixedSubstitute } from '@elisapart/core';
import { z } from 'zod';
import { day } from '@/server/admin-schemas';
import { newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

const body = z.object({
  employeeId: z.uuid(),
  substituteUserId: z.uuid(),
  validFrom: day,
  coversTasksAndApprovals: z.boolean(),
  reason: z.string().trim().max(300).nullable().optional(),
});

export const PUT = route({ auth: 'session', params: newIdParams, body }, async ({ ctx, params, body }) => ({
  data: await setFixedSubstitute(ctx, params.id, body),
}));
