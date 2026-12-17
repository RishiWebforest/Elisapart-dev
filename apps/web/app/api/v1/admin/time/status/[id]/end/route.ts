// POST /api/v1/admin/time/status/:id/end (build step 6, part 2, T-14; ADM-07): who holds `time.status_set_manual` in
// the entry's hotel ends it.
import { endStatusFor } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const POST = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({ data: await endStatusFor(ctx, params.id) }));
