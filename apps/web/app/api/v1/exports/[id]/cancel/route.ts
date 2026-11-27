// POST /api/v1/exports/:id/cancel (slice 2d, EX-4): the person stops their export while it waits or runs.
import { cancelExport } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const params = z.object({ id: z.string().max(64) });

export const POST = route({ auth: 'session', params }, async ({ ctx, params }) => ({ data: await cancelExport(ctx, params.id) }));
