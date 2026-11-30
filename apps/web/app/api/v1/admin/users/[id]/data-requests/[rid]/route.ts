// PUT /api/v1/admin/users/:id/data-requests/:rid: a request that came by letter or e-mail, entered by the
// Super Admin with the day it arrived and a reference (SA-24; DP-3).
import { enterDataRequest } from '@elisapart/core';
import { z } from 'zod';
import { day } from '@/server/admin-schemas';
import { route } from '@/server/route';

const params = z.object({ id: z.uuid(), rid: z.uuid() });
const body = z.object({ receivedOn: day, reference: z.string().min(1).max(300) });

export const PUT = route({ auth: 'session', params, body }, async ({ ctx, params, body }) => ({
  data: await enterDataRequest(ctx, params.id, params.rid, body),
  status: 201,
}));
