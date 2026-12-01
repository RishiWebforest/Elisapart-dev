// PUT /api/v1/admin/employees/:id/salary/:sid (step 3, E-14): salary from a date, in cents (`hr.salary_edit`).
import { changeSalary } from '@elisapart/core';
import { z } from 'zod';
import { day } from '@/server/admin-schemas';
import { newEmployeeSubParams, reason } from '@/server/hr-schemas';
import { route } from '@/server/route';

const body = z.object({ effectiveFrom: day, monthlyGrossCents: z.number().int().min(0).max(1_000_000_000), reason });

export const PUT = route({ auth: 'session', params: newEmployeeSubParams, body }, async ({ ctx, params, body }) => ({
  data: await changeSalary(ctx, params.id, params.sid, body),
}));
