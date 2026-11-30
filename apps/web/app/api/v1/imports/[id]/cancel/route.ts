// POST /api/v1/imports/:id/cancel: an import not yet written is cancelled (ADM-80; IM-6).
import { cancelImport } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const POST = route(
  { auth: 'session', params: z.object({ id: z.uuid() }), body: z.object({ version: z.number().int().min(1) }) },
  async ({ ctx, params, body }) => ({ data: await cancelImport(ctx, params.id, body.version) }),
);
