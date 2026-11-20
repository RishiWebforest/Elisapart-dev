// /api/v1/admin/units/:id: one unit (SA-03). PUT creates a hotel with a client id (D-5); PATCH edits
// name, code and colours (version required).
import { createHotel, getUnit, updateUnit } from '@elisapart/core';
import { z } from 'zod';
import { hexColour, unitCode } from '@/server/admin-schemas';
import { idParams, newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({ data: await getUnit(ctx, params.id) }));

const create = z.object({
  code: unitCode,
  name: z.string().trim().min(1).max(120),
  shortName: z.string().trim().min(1).max(40),
});

export const PUT = route({ auth: 'session', params: newIdParams, body: create }, async ({ ctx, params, body }) => ({
  data: await createHotel(ctx, params.id, body),
  status: 201,
}));

const update = z.object({
  version: z.number().int().min(1),
  name: z.string().trim().min(1).max(120).optional(),
  shortName: z.string().trim().min(1).max(40).optional(),
  code: unitCode.optional(),
  colours: z.object({ primary: hexColour, accent: hexColour }).nullable().optional(),
});

export const PATCH = route({ auth: 'session', params: idParams, body: update }, async ({ ctx, params, body }) => ({
  data: await updateUnit(ctx, params.id, body),
}));
