// PUT /api/v1/admin/representations/:id (step 3, part 3, RE-2): a representation by hand, for a period.
import { startRepresentation } from '@elisapart/core';
import { z } from 'zod';
import { newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

const body = z.object({
  employeeId: z.uuid(),
  substituteUserId: z.uuid().nullable().optional(),
  startsAt: z.iso.datetime({ offset: true }),
  endsAt: z.iso.datetime({ offset: true }).nullable().optional(),
});

export const PUT = route({ auth: 'session', params: newIdParams, body }, async ({ ctx, params, body }) => ({
  data: await startRepresentation(ctx, params.id, body),
}));
