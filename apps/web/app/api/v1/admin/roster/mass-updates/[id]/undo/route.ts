// POST /api/v1/admin/roster/mass-updates/:id/undo (step 5, part 3; ADM-02, R-16): undoes the hotel's latest mass
// change while none of its weeks changed since.
import { undoMassUpdate } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const POST = route({ auth: 'session', params: idParams, body: z.object({}).optional() }, async ({ ctx, params }) => ({
  data: await undoMassUpdate(ctx, params.id),
}));
