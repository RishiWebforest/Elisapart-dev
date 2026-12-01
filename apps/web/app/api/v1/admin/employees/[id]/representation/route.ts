// GET /api/v1/admin/employees/:id/representation (step 3, part 3, ADM-24): the fixed substitute and the
// representations of the person in their home hotel.
import { representationOf } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({
  data: await representationOf(ctx, params.id),
}));
