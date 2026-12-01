// PUT /api/v1/admin/employees/:id/terms/:sid (step 3, E-12): working conditions from a date. The id is
// made by the page; the same request again answers the record.
import { changeTerms } from '@elisapart/core';
import { z } from 'zod';
import { day } from '@/server/admin-schemas';
import { newEmployeeSubParams, reason } from '@/server/hr-schemas';
import { route } from '@/server/route';

const body = z.object({
  effectiveFrom: day,
  workingTimeModelId: z.uuid(),
  weeklyMinutes: z.number().int().min(60).max(3600).nullable().optional(),
  workdaysPerWeek: z.number().min(0.5).max(7).nullable().optional(),
  annualLeaveDays: z.number().min(0).max(60).nullable().optional(),
  jobTicket: z.boolean(),
  jobBike: z.boolean(),
  reason,
});

export const PUT = route({ auth: 'session', params: newEmployeeSubParams, body }, async ({ ctx, params, body }) => ({
  data: await changeTerms(ctx, params.id, params.sid, body),
}));
