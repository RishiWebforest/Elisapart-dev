// POST /api/v1/admin/units/:id/go-live: approve module rows for production (SA-17, M-18…M-20).
import { approveGoLive } from '@elisapart/core';
import { z } from 'zod';
import { day } from '@/server/admin-schemas';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

const body = z.object({
  rows: z
    .array(z.string().regex(/^[a-z-]{2,40}$/))
    .min(1)
    .max(20),
  effectiveDate: day,
  parallelRun: z.object({ legacySystem: z.string().trim().min(1).max(80), plannedEndOn: day }).optional(),
  note: z.string().trim().max(500).optional(),
});

export const POST = route({ auth: 'session', params: idParams, body }, async ({ ctx, params, body }) => ({
  data: await approveGoLive(ctx, params.id, body),
}));
