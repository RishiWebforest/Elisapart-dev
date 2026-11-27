// /api/v1/files/:id/acknowledgments (slice 2d, COM-31; AK-1, AK-7). GET: who was asked to confirm the
// file and who did (who may change it sees everyone; others their own). POST: asks people to confirm
// the current version, with an optional deadline and note.
import { askToConfirm, fileAcknowledgments } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const params = z.object({ id: z.string().max(64) });
const body = z.object({
  userIds: z.array(z.string().max(64)).max(50),
  dueAt: z.iso.datetime({ offset: true }).nullable().optional(),
  note: z.string().max(500).nullable().optional(),
});

export const GET = route({ auth: 'session', params }, async ({ ctx, params }) => ({ data: await fileAcknowledgments(ctx, params.id) }));

export const POST = route({ auth: 'session', params, body }, async ({ ctx, params, body }) => ({
  data: await askToConfirm(ctx, params.id, body),
  status: 201,
}));
