// GET /api/v1/admin/employees/:id/offboarding (step 3, part 3, ADM-23): the exit, the day of deactivation and the open checks (OF-1).
import { offboardingOf } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({ data: await offboardingOf(ctx, params.id) }));
