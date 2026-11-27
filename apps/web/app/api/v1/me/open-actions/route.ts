// GET /api/v1/me/open-actions: the person's open requests to confirm, overdue first ("Open actions" on
// Home; slice 2d, AK-2).
import { myOpenActions } from '@elisapart/core';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session' }, async ({ ctx }) => ({ data: await myOpenActions(ctx) }));
