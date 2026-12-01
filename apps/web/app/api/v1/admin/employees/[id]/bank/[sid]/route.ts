// PUT /api/v1/admin/employees/:id/bank/:sid (step 3, E-15): bank details from a date (`hr.bank_edit`).
import { changeBank } from '@elisapart/core';
import { z } from 'zod';
import { day } from '@/server/admin-schemas';
import { bankBody, newEmployeeSubParams } from '@/server/hr-schemas';
import { route } from '@/server/route';

const body = z.object({ ...bankBody, effectiveFrom: day.nullable().optional() });

export const PUT = route({ auth: 'session', params: newEmployeeSubParams, body }, async ({ ctx, params, body }) => ({
  data: await changeBank(ctx, params.id, params.sid, body),
}));
