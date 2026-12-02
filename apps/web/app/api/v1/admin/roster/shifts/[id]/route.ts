// PUT /api/v1/admin/roster/shifts/:id (step 5, part 1; ADM-03): a draft shift. Without `version` it is made
// under the page's id (the same id again answers the shift made, X-19); with `version` the shift read is changed.
import { saveShift } from '@elisapart/core';
import { z } from 'zod';
import { newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const time = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/);
const body = z.object({
  unitId: z.uuid(),
  employeeId: z.uuid(),
  shiftDate: z.iso.date(),
  startTime: time,
  endTime: time,
  endsNextDay: z.boolean(),
  shiftModelValueId: z.uuid().nullable().optional(),
  unitDepartmentId: z.uuid().nullable().optional(),
  locationId: z.uuid().nullable().optional(),
  locationText: z.string().trim().max(80).nullable().optional(),
  isHomeOffice: z.boolean().optional(),
  internalNote: z.string().trim().max(500).nullable().optional(),
  version: z.number().int().min(1).optional(),
});

export const PUT = route({ auth: 'session', params: newIdParams, body }, async ({ ctx, params, body }) => ({
  data: await saveShift(ctx, params.id, body),
}));
