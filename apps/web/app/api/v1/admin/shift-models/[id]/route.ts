// PUT /api/v1/admin/shift-models/:id (step 5, part 1; ADM-05): the times, colour, default department and
// parameters of a value of the list `shift-model` (R-1). The name is the master value's own (master data route).
import { SHIFT_COLOURS, setShiftModelValues } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const time = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/);
const body = z.object({
  startTime: time,
  endTime: time,
  endsNextDay: z.boolean(),
  colour: z.enum(SHIFT_COLOURS),
  defaultUnitDepartmentId: z.uuid().nullable(),
  parameters: z.record(z.string().trim().min(1).max(40), z.string().trim().max(200)).default({}),
  version: z.number().int().min(0),
});

export const PUT = route({ auth: 'session', params: idParams, body }, async ({ ctx, params, body }) => ({
  data: await setShiftModelValues(ctx, params.id, body),
}));
