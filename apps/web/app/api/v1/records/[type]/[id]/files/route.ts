// GET /api/v1/records/:type/:id/files: the files on a record (slice 2c, FL-1), what the reader may do
// there, and the limits the upload dialog shows. Whoever may see the record sees its files.
import { recordFiles } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const params = z.object({ type: z.string().regex(/^[A-Z][A-Za-z]{1,40}$/), id: z.string().max(64) });
const query = z.object({
  purpose: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,30}$/)
    .optional(),
});

export const GET = route({ auth: 'session', params, query }, async ({ ctx, params, query }) => ({
  data: await recordFiles(ctx, params.type, params.id, query.purpose),
}));
