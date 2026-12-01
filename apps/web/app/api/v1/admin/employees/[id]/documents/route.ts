// GET /api/v1/admin/employees/:id/documents (step 3, part 2, ADM-21): the personnel file, with the
// documents the reader may see (PF-2, PF-3) and the types they may file.
import { personnelFile } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({ data: await personnelFile(ctx, params.id) }));
