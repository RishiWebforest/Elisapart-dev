// PUT /api/v1/admin/users/:id/field-visibility/:fieldKey: does this person see a protected field in
// one hotel (SA-05 "Edit field right"; G-21, decision D-8).
import { setFieldVisibility } from '@elisapart/core';
import { z } from 'zod';
import { day, optionalReason } from '@/server/admin-schemas';
import { route } from '@/server/route';

const params = z.object({ id: z.uuid(), fieldKey: z.string().regex(/^[a-zA-Z]+(\.[a-zA-Z]+){1,3}$/) });
const body = z.object({ visible: z.boolean(), unitId: z.uuid(), validTo: day.nullable().optional(), reason: optionalReason });

export const PUT = route({ auth: 'session', params, body }, async ({ ctx, session, params, body }) => ({
  data: await setFieldVisibility(ctx, session, params.id, params.fieldKey, body),
}));
