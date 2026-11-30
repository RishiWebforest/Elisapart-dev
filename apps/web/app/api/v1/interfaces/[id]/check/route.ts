// POST /api/v1/interfaces/:id/check: "Check now" (SA-12; IF-6): the same check the portal runs by itself.
import { checkInterfaceNow } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const POST = route({ auth: 'session', params: z.object({ id: z.uuid() }) }, async ({ ctx, params }) => ({
  data: await checkInterfaceNow(ctx, params.id),
}));
