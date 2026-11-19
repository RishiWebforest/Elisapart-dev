// GET /api/v1/admin/roles: standard profiles and custom roles with their holders (SA-06).
import { listRoles } from '@elisapart/core';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session' }, async ({ ctx }) => ({ data: await listRoles(ctx) }));
