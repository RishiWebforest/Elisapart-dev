// PUT /api/v1/admin/employees/:id/documents/:sid (step 3, part 2, PF-1): a document of the personnel file
// with its type and visibility (no default); the upload into it follows. The same request again answers
// the same document (X-19).
import { createPersonnelDocument } from '@elisapart/core';
import { z } from 'zod';
import { newEmployeeSubParams } from '@/server/hr-schemas';
import { route } from '@/server/route';

const body = z.object({ documentTypeId: z.uuid(), visibility: z.enum(['EMPLOYEE_VISIBLE', 'INTERNAL']) });

export const PUT = route({ auth: 'session', params: newEmployeeSubParams, body }, async ({ ctx, params, body }) => ({
  data: await createPersonnelDocument(ctx, params.id, params.sid, body),
}));
