// /api/v1/task-series/:id: a recurring task (RC-1 to RC-5). PUT makes it under a client id with its first
// occurrence (a retry returns it); GET for who may see its tasks; PATCH changes what is not made yet.
import { createSeries, getSeries, updateSeries } from '@elisapart/core';
import { z } from 'zod';
import { day } from '@/server/admin-schemas';
import { idParams, newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';
import { seriesFields, version } from '@/server/task-schemas';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({ data: await getSeries(ctx, params.id) }));

const create = z.object({ ...seriesFields, unitId: z.uuid(), templateId: z.uuid().nullable().optional(), startsOn: day });

export const PUT = route({ auth: 'session', params: newIdParams, body: create }, async ({ ctx, params, body }) => ({
  data: await createSeries(ctx, params.id, body),
  status: 201,
}));

const change = z.object({
  ...seriesFields,
  title: seriesFields.title.optional(),
  assigneeUserId: seriesFields.assigneeUserId.optional(),
  rule: seriesFields.rule.optional(),
  version,
});

export const PATCH = route({ auth: 'session', params: idParams, body: change }, async ({ ctx, params, body }) => ({
  data: await updateSeries(ctx, params.id, body),
}));
