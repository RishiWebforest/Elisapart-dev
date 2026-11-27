// POST /api/v1/files/:id/links/:linkId/remove: "remove from this record" (slice 2c, FL-8, decision D-8).
// Nothing is deleted; the record's history keeps it.
import { removeFromRecord } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

const params = z.object({ id: z.uuid(), linkId: z.uuid() });
const body = z.object({ reason: z.string().max(500).nullable().optional() });

export const POST = route({ auth: 'session', params, body }, async ({ ctx, params, body }) => {
  await removeFromRecord(ctx, params.id, params.linkId, body.reason);
  return { data: null, status: 204 };
});
