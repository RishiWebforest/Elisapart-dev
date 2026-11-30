// POST /api/v1/admin/data-requests/:rid/answer: the request is answered, with the day the export was
// handed over (SA-24; DP-4). The person is told.
import { answerDataRequest } from '@elisapart/core';
import { z } from 'zod';
import { day } from '@/server/admin-schemas';
import { route } from '@/server/route';

const params = z.object({ rid: z.uuid() });
const body = z.object({ version: z.number().int().min(1), handedOverOn: day, exportJobId: z.uuid().nullable().optional() });

export const POST = route({ auth: 'session', params, body }, async ({ ctx, params, body }) => ({
  data: await answerDataRequest(ctx, params.rid, body),
}));
