// /api/v1/interfaces/:id (SA-12). GET: one interface with its last error; PATCH: on, off or manual, for
// interfaces that can be off (IF-7): a core service answers INTERFACE_CORE, switching on without a
// documented processor PROCESSOR_NOT_DOCUMENTED.
import { changeInterface, interfaceDetail } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const params = z.object({ id: z.uuid() });

export const GET = route({ auth: 'session', params }, async ({ ctx, params }) => ({ data: await interfaceDetail(ctx, params.id) }));

const change = z.object({
  version: z.number().int().min(1),
  active: z.boolean().optional(),
  mode: z.enum(['AUTOMATIC', 'MANUAL']).optional(),
});

export const PATCH = route({ auth: 'session', params, body: change }, async ({ ctx, params, body }) => ({
  data: await changeInterface(ctx, params.id, body),
}));
