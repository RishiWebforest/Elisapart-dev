// GET /api/v1/system/status: the tiles, the environment and the jobs of System status (SA-16; ER-9).
import { systemStatus } from '@elisapart/core';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session' }, async ({ ctx }) => ({ data: await systemStatus(ctx) }));
