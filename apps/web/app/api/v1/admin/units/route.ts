// GET /api/v1/admin/units: the hotels and Central the person may see, with module counts (SA-01).
import { listUnits } from '@elisapart/core';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session' }, async ({ ctx }) => ({ data: await listUnits(ctx) }));
