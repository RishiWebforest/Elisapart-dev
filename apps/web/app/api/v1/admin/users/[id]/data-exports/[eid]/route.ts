// PUT /api/v1/admin/users/:id/data-exports/:eid: asks for a person's data export under the id the page
// made; answers at once with the job (202). Its state, cancel and download are the export routes of 2d
// (`exports/:id`) (SA-24; DX-1, DX-2).
import { PERSON_EXPORT_PARTS, requestPersonExport } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

const params = z.object({ id: z.uuid(), eid: z.uuid() });
const body = z.object({
  parts: z.array(z.enum(PERSON_EXPORT_PARTS)).min(1).max(PERSON_EXPORT_PARTS.length),
  tableFormat: z.enum(['XLSX', 'CSV']),
  reason: z.string().max(300).nullable().optional(),
  requestId: z.uuid().nullable().optional(),
});

export const PUT = route({ auth: 'session', params, body }, async ({ ctx, params, body }) => ({
  data: await requestPersonExport(ctx, params.id, params.eid, body),
  status: 202,
}));
