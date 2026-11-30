// POST /api/v1/problem-reports/:id/replies: an answer to the reporter; it goes to their Info Board and
// stays on the report (SA-16; PB-3). The reply's id is made by the page: sent twice, one reply.
import { replyToProblemReport } from '@elisapart/core';
import { z } from 'zod';
import { newId as newIdSchema } from '@/server/auth-schemas';
import { route } from '@/server/route';

const body = z.object({ id: newIdSchema, text: z.string().max(2000) });

export const POST = route({ auth: 'session', params: z.object({ id: z.uuid() }), body }, async ({ ctx, params, body }) => ({
  data: await replyToProblemReport(ctx, params.id, body.id, body.text),
  status: 201,
}));
