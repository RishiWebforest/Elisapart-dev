// POST /api/v1/admin/roster/copies/:id (step 5, part 3; ADM-02 "Copy", R-15): copies the drafts of one week into
// another under the page's id (the same id again answers the copy made, X-19).
import { copyShifts } from '@elisapart/core';
import { z } from 'zod';
import { newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const body = z.object({
  unitId: z.uuid(),
  sourceWeekStart: z.iso.date(),
  targetWeekStart: z.iso.date(),
  scope: z.enum(['WEEK', 'DEPARTMENT', 'EMPLOYEES']),
  departmentIds: z.array(z.uuid()).max(50).optional(),
  employeeIds: z.array(z.uuid()).max(500).optional(),
  conflictMode: z.enum(['SKIP', 'MARK']).optional(),
});

export const POST = route({ auth: 'session', params: newIdParams, body }, async ({ ctx, params, body }) => ({
  data: await copyShifts(ctx, params.id, body),
}));
