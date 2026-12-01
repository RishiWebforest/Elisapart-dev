// POST /api/v1/admin/employees/:id/exit: sets or moves the exit date (E-5; a day in the past needs a reason, E-18).
import { setExitDate } from '@elisapart/core';
import { z } from 'zod';
import { day } from '@/server/admin-schemas';
import { idParams } from '@/server/auth-schemas';
import { reason, version } from '@/server/hr-schemas';
import { route } from '@/server/route';

export const POST = route(
  { auth: 'session', params: idParams, body: z.object({ version, exitDate: day, reason }) },
  async ({ ctx, params, body }) => ({
    data: await setExitDate(ctx, params.id, body),
  }),
);
