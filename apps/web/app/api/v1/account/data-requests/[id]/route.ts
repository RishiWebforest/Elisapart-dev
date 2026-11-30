// PUT /api/v1/account/data-requests/:id: the signed-in person asks for their data (COM-21; DP-2). The
// same id again returns the request.
import { requestMyData } from '@elisapart/core';
import { newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const PUT = route({ auth: 'session', params: newIdParams }, async ({ ctx, params }) => ({
  data: await requestMyData(ctx, params.id),
  status: 201,
}));
