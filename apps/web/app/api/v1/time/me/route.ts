// GET /api/v1/time/me (build step 6, part 2; EMP-04): the person's open sessions (normally one), today's shifts and
// whether home office can start now (T-12), in the hotels where they clock their own time. Someone who clocks nowhere
// gets an empty view.
import { myTime } from '@elisapart/core';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session' }, async ({ ctx }) => ({ data: await myTime(ctx) }));
