// /api/v1/imports/:id (ADM-80; IM-2, IM-3). PUT takes the CSV file as it is (no form encoding) with the
// import's type, list, source note and effective date in the address; the whole file is checked, then
// every row in the background: the answer is the job (202). GET shows the job and its rows.
import { importDetail, startImport } from '@elisapart/core';
import { z } from 'zod';
import { newIdParams } from '@/server/auth-schemas';
import { day } from '@/server/admin-schemas';
import { readBytes, route } from '@/server/route';

export const dynamic = 'force-dynamic';

/** The transport's ceiling; the setting `imports.maxBytes` is checked by core. */
const CEILING = 50_000_000;

const putQuery = z.object({
  type: z
    .string()
    .regex(/^[a-z][a-z0-9-]*$/)
    .max(40),
  listKey: z.string().max(60).optional(),
  sourceNote: z.string().min(1).max(300),
  effectiveDate: day.optional(),
  fileName: z.string().min(1).max(200),
});
const getQuery = z.object({
  state: z.enum(['VALID', 'ERROR', 'SKIPPED', 'IMPORTED']).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export const PUT = route(
  { auth: 'session', params: newIdParams, query: putQuery, maxBodyBytes: CEILING },
  async ({ ctx, params, query, request }) => ({
    data: await startImport(ctx, params.id, {
      type: query.type,
      options: { listKey: query.listKey },
      sourceNote: query.sourceNote,
      effectiveDate: query.effectiveDate ?? null,
      fileName: query.fileName,
      bytes: new Uint8Array(await readBytes(request, CEILING)),
    }),
    status: 202,
  }),
);

export const GET = route({ auth: 'session', params: z.object({ id: z.uuid() }), query: getQuery }, async ({ ctx, params, query }) => ({
  data: await importDetail(ctx, params.id, query),
}));
