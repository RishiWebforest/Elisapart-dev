// PUT /api/v1/admin/time/home-office/:employeeId (build step 6, part 4, T-46, D-8; ADM-18): home office given or taken
// away for a person in the hotel, from now, through the rights engine. Taking it away needs a reason.
import { setHomeOffice } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';
import { homeOfficeBody } from '@/server/time-schemas';

const params = z.object({ employeeId: z.uuid() });

export const PUT = route({ auth: 'session', params, body: homeOfficeBody }, async ({ ctx, params, body }) => ({
  data: { line: await setHomeOffice(ctx, params.employeeId, body) },
}));
