// GET /api/v1/account/return-summary (step 3, part 3, COM-33): the return summary waiting for the person, if any.
import { myReturnSummary } from '@elisapart/core';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session' }, async ({ ctx }) => ({ data: await myReturnSummary(ctx) }));
