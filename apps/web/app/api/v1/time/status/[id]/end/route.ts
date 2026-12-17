// POST /api/v1/time/status/:id/end (build step 6, part 2, T-13; EMP-04): the person ends their own status. Ending it
// twice answers the entry as it is.
import { endStatus } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const POST = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({ data: await endStatus(ctx, params.id) }));
