// GET /api/v1/account/privacy: what is stored about the signed-in person, their confirmations, the
// privacy contact and their request for their data (COM-21; DP-1).
import { myPrivacy } from '@elisapart/core';
import { route } from '@/server/route';

export const GET = route({ auth: 'session' }, async ({ ctx }) => ({ data: await myPrivacy(ctx) }));
