// GET /api/v1/admin/users/:id/data-export: a person's requests and every export of them (SA-24; DX-6).
import { personDataExport } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const params = z.object({ id: z.uuid() });

export const GET = route({ auth: 'session', params }, async ({ ctx, params }) => ({ data: await personDataExport(ctx, params.id) }));
