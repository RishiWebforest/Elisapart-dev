// /api/v1/saved-views/:id (COM-19; SV-2, SV-3, SV-7): PUT saves a view under a client id (a personal one,
// or a published default for a role or a hotel); PATCH renames, changes its settings or makes it the
// start view; DELETE removes it.
import { changeView, deleteView, saveView, VIEW_LIST_KEYS } from '@elisapart/core';
import { z } from 'zod';
import { idParams, newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

const settings = z.object({
  filters: z.record(z.string(), z.string().max(100)).optional(),
  sort: z.string().max(30).nullable().optional(),
  limit: z.number().int().nullable().optional(),
  columns: z
    .array(z.object({ key: z.string().max(30), shown: z.boolean() }))
    .max(20)
    .nullable()
    .optional(),
});

const create = z.object({
  listKey: z.enum(VIEW_LIST_KEYS as [string, ...string[]]),
  name: z.string().max(60),
  kind: z.enum(['PERSONAL', 'ROLE_DEFAULT', 'HOTEL_DEFAULT']).optional(),
  roleId: z.uuid().nullable().optional(),
  unitId: z.uuid().nullable().optional(),
  basedOnId: z.uuid().nullable().optional(),
  settings,
  isStart: z.boolean().optional(),
  replace: z.boolean().optional(),
});

export const PUT = route({ auth: 'session', params: newIdParams, body: create }, async ({ ctx, params, body }) => ({
  data: await saveView(ctx, params.id, body),
  status: 201,
}));

const change = z.object({
  version: z.number().int().min(1),
  name: z.string().max(60).optional(),
  settings: settings.optional(),
  isStart: z.boolean().optional(),
});

export const PATCH = route({ auth: 'session', params: idParams, body: change }, async ({ ctx, params, body }) => ({
  data: await changeView(ctx, params.id, body),
}));

export const DELETE = route(
  { auth: 'session', params: idParams, body: z.object({ version: z.number().int().min(1) }) },
  async ({ ctx, params, body }) => {
    await deleteView(ctx, params.id, body.version);
    return { data: { deleted: true } };
  },
);
