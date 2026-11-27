// POST /api/v1/acknowledgments/:id/confirm (slice 2d, AK-3): the person confirms "read and understood";
// pressing twice confirms once; after the deadline it is marked late.
import { confirmAcknowledgment } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const params = z.object({ id: z.string().max(64) });

export const POST = route({ auth: 'session', params }, async ({ ctx, params }) => ({ data: await confirmAcknowledgment(ctx, params.id) }));
