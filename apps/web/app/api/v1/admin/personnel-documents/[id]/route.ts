// /api/v1/admin/personnel-documents/:id (step 3, part 2, ADM-21): one document (opening an internal or
// disciplinary one is logged, PF-3); its type, visibility and "official" by who manages the file (PF-4).
import { personnelDocument, updatePersonnelDocument } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { version } from '@/server/hr-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const body = z.object({
  version,
  documentTypeId: z.uuid().optional(),
  visibility: z.enum(['EMPLOYEE_VISIBLE', 'INTERNAL']).optional(),
  official: z.literal(true).optional(),
});

export const GET = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({
  data: await personnelDocument(ctx, params.id),
}));

export const PATCH = route({ auth: 'session', params: idParams, body }, async ({ ctx, params, body }) => ({
  data: await updatePersonnelDocument(ctx, params.id, body),
}));
