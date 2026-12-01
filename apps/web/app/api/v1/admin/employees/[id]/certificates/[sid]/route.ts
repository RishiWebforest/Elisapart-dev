// PUT /api/v1/admin/employees/:id/certificates/:sid (step 3, part 2, PF-5): the payroll office files a
// certificate in the person's file; the upload into it follows.
import { fileCertificate } from '@elisapart/core';
import { newEmployeeSubParams } from '@/server/hr-schemas';
import { route } from '@/server/route';

export const PUT = route({ auth: 'session', params: newEmployeeSubParams }, async ({ ctx, params }) => ({
  data: await fileCertificate(ctx, params.id, params.sid),
}));
