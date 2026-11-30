// GET /api/v1/imports: the imports, newest first, with the pager (ADM-80; IM-1).
import { listImports } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({ page: z.coerce.number().int().min(1).optional(), limit: z.coerce.number().int().min(1).max(50).optional() });

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => ({ data: await listImports(ctx, query) }));
