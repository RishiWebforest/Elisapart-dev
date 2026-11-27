// POST /api/v1/acknowledgments/:id/cancel (slice 2d, AK-6): who asked, or who may change the file, takes
// an open request back.
import { cancelAcknowledgment } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const params = z.object({ id: z.string().max(64) });

export const POST = route({ auth: 'session', params }, async ({ ctx, params }) => {
  await cancelAcknowledgment(ctx, params.id);
  return { data: null, status: 204 };
});
