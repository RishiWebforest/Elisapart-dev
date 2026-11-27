// POST /api/v1/templates/:id/copy (slice 2e, TP-3): a hotel copies an adjustable central template as its
// own; the copy names its source. A locked one: TEMPLATE_LOCKED.
import { copyTemplate } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const params = z.object({ id: z.string().max(64) });
const body = z.object({ newId: z.uuidv7(), unitId: z.string().max(64), name: z.string().max(200).nullable().optional() });

export const POST = route({ auth: 'session', params, body }, async ({ ctx, params, body }) => ({
  data: await copyTemplate(ctx, params.id, body),
  status: 201,
}));
