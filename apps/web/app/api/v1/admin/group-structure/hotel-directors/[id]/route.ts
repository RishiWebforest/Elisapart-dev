// PUT /api/v1/admin/group-structure/hotel-directors/:id: "Change hotel director" of the hotel :id
// (SA-22, rule G-16). The directors before end on the chosen day; the new one starts then.
import { changeHotelDirector } from '@elisapart/core';
import { z } from 'zod';
import { day } from '@/server/admin-schemas';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

const body = z.object({ userId: z.uuid(), acting: z.boolean(), effectiveFrom: day.optional() });

export const PUT = route({ auth: 'session', params: idParams, body }, async ({ ctx, session, params, body }) => ({
  data: await changeHotelDirector(ctx, session, params.id, body),
}));
