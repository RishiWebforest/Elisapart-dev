// /api/v1/files/:id (slice 2c, COM-17): the file as the viewer shows it (GET: facts, records, versions,
// what the reader may do; `version` shows an older one, `from` names the link it was opened from), and
// its title and tags (PATCH, FL-7, with the version counter).
import { fileDetail, updateFile } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({ version: z.coerce.number().int().min(1).max(100_000).optional(), from: z.uuid().optional() });
const body = z.object({
  version: z.number().int().min(1),
  title: z.string().max(400).optional(),
  tags: z.array(z.string().max(100)).max(50).optional(),
  documentTypeId: z.uuid().nullable().optional(),
  validUntil: z.string().max(10).nullable().optional(),
});

export const GET = route({ auth: 'session', params: idParams, query }, async ({ ctx, params, query }) => ({
  data: await fileDetail(ctx, params.id, { versionNo: query.version, fromLinkId: query.from }),
}));

export const PATCH = route({ auth: 'session', params: idParams, body }, async ({ ctx, params, body }) => ({
  data: await updateFile(ctx, params.id, body),
}));
