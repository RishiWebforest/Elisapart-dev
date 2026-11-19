// POST /api/v1/admin/users/:id/change-profile: the old profile ends at the chosen date, the new one starts (G-22).
import { changeProfile } from '@elisapart/core';
import { z } from 'zod';
import { day } from '@/server/admin-schemas';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

const body = z.object({ fromAssignmentId: z.uuid(), roleId: z.uuid(), effectiveFrom: day.optional() });

export const POST = route({ auth: 'session', params: idParams, body }, async ({ ctx, session, params, body }) => ({
  data: await changeProfile(ctx, session, params.id, body),
}));
