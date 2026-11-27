// /api/v1/exports/:id (slice 2d, SA-13 export; EX-1 to EX-4). PUT asks for an export under the id the
// page made and answers at once (202); GET shows its state and progress.
import { EXPORT_FORMATS, EXPORT_KINDS, exportJob, requestExport } from '@elisapart/core';
import { z } from 'zod';
import { newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';
import { accessQuery, auditQuery } from '../../audit/query';

export const dynamic = 'force-dynamic';

const params = z.object({ id: z.string().max(64) });
const body = z.object({
  kind: z.enum(EXPORT_KINDS),
  format: z.enum(EXPORT_FORMATS),
  filters: auditQuery.omit({ cursor: true }).merge(accessQuery.omit({ cursor: true })),
});

export const PUT = route({ auth: 'session', params: newIdParams, body }, async ({ ctx, params, body }) => ({
  data: await requestExport(ctx, params.id, body),
  status: 202,
}));

export const GET = route({ auth: 'session', params }, async ({ ctx, params }) => ({ data: await exportJob(ctx, params.id) }));
