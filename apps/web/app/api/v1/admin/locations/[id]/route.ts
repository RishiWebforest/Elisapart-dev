// /api/v1/admin/locations/:id (step 4): GET one location with its notes (ADM-60); PUT a new apartment or
// area under the page's id (X-19); PATCH a change with the version (LC-2, LC-4, LC-6).
import { createLocation, getLocation, updateLocation } from '@elisapart/core';
import { z } from 'zod';
import { idParams, newIdParams } from '@/server/auth-schemas';
import { version } from '@/server/hr-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const text = (max: number) => z.string().trim().max(max).nullable().optional();
const fields = {
  number: text(20),
  name: text(80),
  floorLabel: text(20),
  floorOrder: z.number().int().min(-200).max(200).nullable().optional(),
  apartmentCategory: text(60),
  areaTypeId: z.uuid().nullable().optional(),
  responsibleUserId: z.uuid().nullable().optional(),
  responsibleDepartmentId: z.uuid().nullable().optional(),
};

export const GET = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({ data: await getLocation(ctx, params.id) }));

export const PUT = route(
  { auth: 'session', params: newIdParams, body: z.object({ unitId: z.uuid(), kind: z.enum(['APARTMENT', 'AREA']), ...fields }) },
  async ({ ctx, params, body }) => ({ data: await createLocation(ctx, params.id, body) }),
);

export const PATCH = route(
  { auth: 'session', params: idParams, body: z.object({ version, ...fields }) },
  async ({ ctx, params, body }) => ({
    data: await updateLocation(ctx, params.id, body),
  }),
);
