// GET /api/v1/admin/users/:id/rights: profiles, rights per module and hotel, individual rights and
// field rights of one person (SA-05).
import { userRights } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({ data: await userRights(ctx, params.id) }));
