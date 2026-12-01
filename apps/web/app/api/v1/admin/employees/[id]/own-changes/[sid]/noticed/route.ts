// POST /api/v1/admin/employees/:id/own-changes/:sid/noticed (step 3, E-16): "Seen".
import { noticeOwnChange } from '@elisapart/core';
import { employeeSubParams } from '@/server/hr-schemas';
import { route } from '@/server/route';

export const POST = route({ auth: 'session', params: employeeSubParams }, async ({ ctx, params }) => ({
  data: await noticeOwnChange(ctx, params.id, params.sid),
}));
