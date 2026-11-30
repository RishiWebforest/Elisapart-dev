// /api/v1/processors/:id (SA-28). PUT adds a service under the id the page made (the same id again
// returns it; PR-1); GET reads one; PATCH changes it, retires it or brings it back (PR-4). Its two
// documents go through the file service (`/records/Processor/:id/files?purpose=agreement|privacy`).
import { changeProcessor, processorDetail, saveProcessor } from '@elisapart/core';
import { z } from 'zod';
import { day } from '@/server/admin-schemas';
import { newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const fields = {
  name: z.string().trim().min(1).max(120),
  kind: z.string().min(1).max(40),
  provider: z.string().max(160).nullable().optional(),
  purpose: z.string().trim().min(1).max(500),
  dataCategories: z.string().trim().min(1).max(500),
  location: z.string().max(160).nullable().optional(),
  agreementSignedOn: day.nullable().optional(),
  reviewDueOn: day.nullable().optional(),
};

export const GET = route({ auth: 'session', params: z.object({ id: z.uuid() }) }, async ({ ctx, params }) => ({
  data: await processorDetail(ctx, params.id),
}));

export const PUT = route({ auth: 'session', params: newIdParams, body: z.object(fields) }, async ({ ctx, params, body }) => ({
  data: await saveProcessor(ctx, params.id, body),
  status: 201,
}));

const change = z.object({ ...fields, version: z.number().int().min(1), retired: z.boolean().optional() }).partial({
  name: true,
  kind: true,
  purpose: true,
  dataCategories: true,
});

export const PATCH = route({ auth: 'session', params: z.object({ id: z.uuid() }), body: change }, async ({ ctx, params, body }) => ({
  data: await changeProcessor(ctx, params.id, body),
}));
