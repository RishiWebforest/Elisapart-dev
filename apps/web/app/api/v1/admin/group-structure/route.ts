// GET /api/v1/admin/group-structure: owners, group managers with their hotels, the hotel director
// of each hotel and who holds the central areas (SA-22).
import { groupStructure } from '@elisapart/core';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session' }, async ({ ctx }) => ({ data: await groupStructure(ctx) }));
