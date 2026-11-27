// GET /api/v1/tasks/:id/checklist: the run of a checklist task with its items and photos (COM-12).
import { getChecklist } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({ data: await getChecklist(ctx, params.id) }));
