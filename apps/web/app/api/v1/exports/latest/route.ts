// GET /api/v1/exports/latest: the person's newest audit export of the last days, for the banner on
// SA-13 (slice 2d); null when there is none.
import { latestExport } from '@elisapart/core';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session' }, async ({ ctx }) => ({ data: await latestExport(ctx) }));
