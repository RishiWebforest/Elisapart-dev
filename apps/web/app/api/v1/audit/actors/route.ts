// GET /api/v1/audit/actors: who wrote entries in the period (people, System, interfaces), for the
// person filter of the audit search (slice 2d, SA-13).
import { auditActors } from '@elisapart/core';
import { route } from '@/server/route';
import { auditQuery } from '../query';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', query: auditQuery }, async ({ ctx, query }) => ({ data: await auditActors(ctx, query) }));
