// /api/v1/documents/:id (step 3, part 2, EMP-21, EMP-22): PUT a document of one's own file (PF-4; the
// upload into it follows); GET one of one's documents.
import { createOwnDocument, personnelDocument } from '@elisapart/core';
import { z } from 'zod';
import { idParams, newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({
  data: await personnelDocument(ctx, params.id),
}));

export const PUT = route(
  { auth: 'session', params: newIdParams, body: z.object({ documentTypeId: z.uuid() }) },
  async ({ ctx, params, body }) => ({
    data: await createOwnDocument(ctx, params.id, body),
  }),
);
