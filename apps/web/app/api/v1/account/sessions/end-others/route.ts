// POST /api/v1/account/sessions/end-others: end every session of the person except this one.
import { endOtherSessions } from '@elisapart/core';
import { route } from '@/server/route';

export const POST = route({ auth: 'session-restricted' }, async ({ session, client }) => ({
  data: await endOtherSessions(session, client),
}));
