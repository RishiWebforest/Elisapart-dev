// POST /api/v1/admin/time/corrections/:id/decision (build step 6, part 3, T-20 to T-22; ADM-10, DH-04, My Approvals):
// approve, approve adjusted or reject, with the version; never about oneself. Answers the request and the record's
// new version.
import { decideCorrection, type DecisionInput } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';
import { decisionBody } from '@/server/time-schemas';

export const POST = route({ auth: 'session', params: idParams, body: decisionBody }, async ({ ctx, params, body }) => ({
  data: await decideCorrection(ctx, params.id, body as DecisionInput),
}));
