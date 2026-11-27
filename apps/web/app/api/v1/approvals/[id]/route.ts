// GET /api/v1/approvals/:id: one request for who may decide it, also once decided or no longer needed
// (COM-14). Deciding goes through the source's own route (a list value: POST /master-values/:id/review).
import { getApproval } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({ data: await getApproval(ctx, params.id) }));
