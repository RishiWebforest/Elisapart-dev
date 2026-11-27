// POST /api/v1/templates/:id/reactivate (slice 2e, TP-5): a template is offered again.
import { setTemplateActive } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const params = z.object({ id: z.string().max(64) });
const body = z.object({ version: z.number().int().min(1) });

export const POST = route({ auth: 'session', params, body }, async ({ ctx, params, body }) => ({
  data: await setTemplateActive(ctx, params.id, { version: body.version, active: true }),
}));
