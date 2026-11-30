// POST /api/v1/imports/:id/execute: "Import valid rows" after the preview (ADM-80; IM-5). Answers 202.
import { executeImport } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const POST = route(
  { auth: 'session', params: z.object({ id: z.uuid() }), body: z.object({ version: z.number().int().min(1) }) },
  async ({ ctx, params, body }) => ({ data: await executeImport(ctx, params.id, body.version), status: 202 }),
);
