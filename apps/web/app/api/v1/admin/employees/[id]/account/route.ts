// PUT /api/v1/admin/employees/:id/account: links the employee to an account, or removes the link (E-6).
import { linkAccount } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { version } from '@/server/hr-schemas';
import { route } from '@/server/route';

export const PUT = route(
  { auth: 'session', params: idParams, body: z.object({ version, userId: z.uuid().nullable() }) },
  async ({ ctx, params, body }) => ({ data: await linkAccount(ctx, params.id, body) }),
);
