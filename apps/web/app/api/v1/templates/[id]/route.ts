// /api/v1/templates/:id (slice 2e, SA-09; TP-1 to TP-6). PUT makes a template under the id the page made
// (with version 1; the same again returns it); GET reads it (a version with `?version=`); PATCH changes
// its name, lock or content (new content is a new version).
import { createTemplate, getTemplate, TEMPLATE_KINDS, updateTemplate } from '@elisapart/core';
import { z } from 'zod';
import { newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const params = z.object({ id: z.string().max(64) });
const use = z.enum(['LOCKED', 'ADJUSTABLE', 'LOCAL']);
const create = z.object({
  kind: z.enum(TEMPLATE_KINDS),
  name: z.string().max(200),
  use,
  unitId: z.string().max(64).nullable().optional(),
  content: z.unknown(),
  note: z.string().max(500).nullable().optional(),
});
const change = z.object({
  version: z.number().int().min(1),
  name: z.string().max(200).optional(),
  use: use.optional(),
  content: z.unknown().optional(),
  note: z.string().max(500).nullable().optional(),
});
const query = z.object({ version: z.coerce.number().int().min(1).max(100_000).optional() });

export const PUT = route({ auth: 'session', params: newIdParams, body: create }, async ({ ctx, params, body }) => ({
  data: await createTemplate(ctx, params.id, body),
  status: 201,
}));

export const GET = route({ auth: 'session', params, query }, async ({ ctx, params, query }) => ({
  data: await getTemplate(ctx, params.id, query.version ?? null),
}));

export const PATCH = route({ auth: 'session', params, body: change }, async ({ ctx, params, body }) => ({
  data: await updateTemplate(ctx, params.id, body),
}));
