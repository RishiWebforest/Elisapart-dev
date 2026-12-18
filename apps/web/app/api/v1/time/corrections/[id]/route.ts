// PUT /api/v1/time/corrections/:id (build step 6, part 3, T-18; EMP-06): the person asks to correct one entry of their
// own record, or a missing day, under the id the page made; the same id twice is one request (X-19).
// GET /api/v1/time/corrections/:id (EMP-07, ADM-10): the request for the person it is about, or for who may decide it;
// anyone else "not found" (R-19).
import { correctionDetail, requestCorrection, type CorrectionInput } from '@elisapart/core';
import { idParams, newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';
import { correctionBody } from '@/server/time-schemas';

export const dynamic = 'force-dynamic';

export const PUT = route({ auth: 'session', params: newIdParams, body: correctionBody }, async ({ ctx, params, body }) => ({
  data: await requestCorrection(ctx, params.id, body as CorrectionInput),
}));

export const GET = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({
  data: await correctionDetail(ctx, params.id),
}));
