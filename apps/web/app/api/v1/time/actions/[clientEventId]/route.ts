// POST /api/v1/time/actions/:clientEventId (build step 6, part 2, T-7 and T-12; EMP-04): a button on the own phone,
// under the id the page made when it was pressed. Pauses with `time.clock_own`; home office also with
// `time.clock_home_office` and a home-office shift. The same id twice is one press (X-19).
import { clockOwn } from '@elisapart/core';
import { z } from 'zod';
import { newId } from '@/server/auth-schemas';
import { route } from '@/server/route';
import { ownActionBody } from '@/server/time-schemas';

const params = z.object({ clientEventId: newId });

export const POST = route({ auth: 'session', params, body: ownActionBody }, async ({ ctx, params, body }) => ({
  data: await clockOwn(ctx, params.clientEventId, body),
}));
