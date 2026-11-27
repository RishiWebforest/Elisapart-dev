// GET /api/v1/acknowledgments/:id: one request to confirm, for its person (the dialog COM-31; slice 2d).
import { acknowledgmentFor } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const params = z.object({ id: z.string().max(64) });

export const GET = route({ auth: 'session', params }, async ({ ctx, params }) => ({ data: await acknowledgmentFor(ctx, params.id) }));
