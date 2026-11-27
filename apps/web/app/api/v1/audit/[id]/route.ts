// GET /api/v1/audit/:id: one entry of the audit log with every field (slice 2d, SA-13; AU-3).
import { auditEntry } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const params = z.object({ id: z.string().max(64) });

export const GET = route({ auth: 'session', params }, async ({ ctx, params }) => ({ data: await auditEntry(ctx, params.id) }));
