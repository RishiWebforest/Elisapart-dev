// GET /api/v1/account/representations (step 3, part 3, RE-4): the representations the person runs now, with the open tasks to take over.
import { myRepresentations } from '@elisapart/core';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session' }, async ({ ctx }) => ({ data: await myRepresentations(ctx) }));
