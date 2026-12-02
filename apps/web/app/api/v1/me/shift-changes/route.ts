// GET /api/v1/me/shift-changes (step 5, part 2): the person's shift changes waiting for confirmation (Home).
import { myOpenShiftChanges } from '@elisapart/core';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session' }, async ({ ctx }) => ({ data: await myOpenShiftChanges(ctx) }));
