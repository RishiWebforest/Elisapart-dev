// Build step 6, T-3 (ADM-20's PIN card, ADM-18): a person's clock-in PIN.
//   GET:  whether one is active, since when and by whom (never the PIN)
//   POST: a new PIN, drawn by the portal and answered once; it replaces the old one
import { assignPin, pinStateOf } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({
  data: await pinStateOf(ctx, params.id),
}));

export const POST = route({ auth: 'session', params: idParams }, async ({ ctx, params, client }) => ({
  data: await assignPin(ctx, params.id, client),
  status: 201,
}));
