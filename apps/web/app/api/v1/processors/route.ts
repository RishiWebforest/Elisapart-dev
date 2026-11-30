// GET /api/v1/processors: the processor register (SA-28; PR-1 to PR-6): every outside service that
// receives personal data, with its state and what its documentation still misses.
import { listProcessors } from '@elisapart/core';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session' }, async ({ ctx }) => ({ data: await listProcessors(ctx) }));
