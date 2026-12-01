// PUT /api/v1/account/employee/bank/:id (step 3, E-16): the person's own new bank details, from today;
// marked for payroll and told to the hotel and the Super Admin.
import { changeOwnBank } from '@elisapart/core';
import { z } from 'zod';
import { newIdParams } from '@/server/auth-schemas';
import { bankBody } from '@/server/hr-schemas';
import { route } from '@/server/route';

export const PUT = route({ auth: 'session', params: newIdParams, body: z.object(bankBody) }, async ({ ctx, params, body }) => ({
  data: await changeOwnBank(ctx, params.id, body),
}));
