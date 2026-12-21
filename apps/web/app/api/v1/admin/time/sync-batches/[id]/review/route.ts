// POST /api/v1/admin/time/sync-batches/:id/review (build step 6, part 4, T-43, D-6; ADM-07, ADM-08): "Als geprüft
// markieren" for a phone's sending, once, with the version. Changes no record.
import { reviewSyncBatch } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { version } from '@/server/hr-schemas';
import { route } from '@/server/route';

const body = z.object({ version });

export const POST = route({ auth: 'session', params: idParams, body }, async ({ ctx, params, body }) => ({
  data: { batch: await reviewSyncBatch(ctx, params.id, body) },
}));
