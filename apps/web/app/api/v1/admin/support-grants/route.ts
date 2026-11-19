// GET /api/v1/admin/support-grants: running and planned support access, the history, and what the
// grant dialog offers (SA-25).
import { supportAccess } from '@elisapart/core';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session' }, async ({ ctx }) => ({ data: await supportAccess(ctx) }));
