// GET /api/v1/admin/rollout: module rows × units and the go-live log (SA-17).
import { rollout } from '@elisapart/core';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session' }, async ({ ctx }) => ({ data: await rollout(ctx) }));
