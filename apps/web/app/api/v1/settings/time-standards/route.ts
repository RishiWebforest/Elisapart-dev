// GET /api/v1/settings/time-standards (build step 6, part 4, T-48, D-10; SA-20): the central roster and time-tracking
// standards, each with the hotels whose own value counts now. Saved through PUT /admin/settings/:key.
import { timeStandards } from '@elisapart/core';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session' }, async ({ ctx }) => ({ data: await timeStandards(ctx) }));
