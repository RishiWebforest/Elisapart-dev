// POST /api/v1/admin/view-as/end: ends the person's running view. The one change that is allowed
// while a view runs (rule V-3), besides signing out and unlocking.
import { endViewAs } from '@elisapart/core';
import { route } from '@/server/route';

export const POST = route({ auth: 'session', duringView: 'own' }, async ({ session, client }) => ({
  data: await endViewAs(session, client),
}));
