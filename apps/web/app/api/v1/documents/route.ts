// GET /api/v1/documents (step 3, part 2, EMP-21): the person's own documents marked for them and their
// own uploads, with the types they may upload.
import { myDocuments } from '@elisapart/core';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session' }, async ({ ctx }) => ({ data: await myDocuments(ctx) }));
