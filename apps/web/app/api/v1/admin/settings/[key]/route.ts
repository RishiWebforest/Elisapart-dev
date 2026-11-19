// PUT /api/v1/admin/settings/:key: a central or unit value of a registered setting (X-6).
import { changeSetting } from '@elisapart/core';
import { z } from 'zod';
import { reason } from '@/server/admin-schemas';
import { route } from '@/server/route';

const params = z.object({ key: z.string().regex(/^[a-z][a-zA-Z0-9.]{2,80}$/) });
const body = z.object({ unitId: z.uuid().optional(), value: z.unknown(), reason: reason.optional() });

export const PUT = route({ auth: 'session', params, body }, async ({ ctx, params, body }) => ({
  data: await changeSetting(ctx, params.key, body),
}));
