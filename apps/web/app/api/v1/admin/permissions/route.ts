// GET /api/v1/admin/permissions: the permission catalogue with flags and levels (SA-05, SA-06).
import { listPermissions } from '@elisapart/core';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session' }, async ({ ctx }) => ({ data: await listPermissions(ctx) }));
