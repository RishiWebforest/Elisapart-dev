// GET /api/v1/interfaces: the interfaces the reader may see (SA-12; IF-3, IF-8): the group's services
// and their hotels' interfaces, each with its state, its last success and how it runs here.
import { listInterfaces } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({
  unitId: z.uuid().optional(),
  state: z.enum(['INACTIVE', 'MANUAL', 'ERROR', 'UNKNOWN', 'ACTIVE']).optional(),
});

export const GET = route({ auth: 'session', query }, async ({ ctx, query }) => ({ data: await listInterfaces(ctx, query) }));
