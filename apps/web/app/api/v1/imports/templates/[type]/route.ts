// GET /api/v1/imports/templates/:type: the CSV template of an import type (ADM-80), for who may import.
import { importTemplate, listImports } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const GET = route(
  {
    auth: 'session',
    params: z.object({
      type: z
        .string()
        .regex(/^[a-z][a-z0-9-]*$/)
        .max(40),
    }),
  },
  async ({ ctx, params }) => {
    // The import right, as the list of imports asks for it.
    await listImports(ctx, { limit: 1 });
    const template = importTemplate(params.type);
    return new Response(new Uint8Array(template.bytes), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="${template.fileName}"`,
        'cache-control': 'private, no-store',
      },
    });
  },
);
