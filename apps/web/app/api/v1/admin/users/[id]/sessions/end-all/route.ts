// POST /api/v1/admin/users/:id/sessions/end-all: end every session of one account (SA-07).
import { adminEndAllSessions } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

const body = z.object({ reason: z.string().trim().min(1).max(500).optional() }).optional();

export const POST = route({ auth: 'session', params: idParams, body }, async ({ ctx, params, body, client }) => ({
  data: await adminEndAllSessions(ctx, params.id, client, body?.reason),
}));
