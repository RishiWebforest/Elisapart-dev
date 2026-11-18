// GET /api/v1/auth/session: what the app shell needs: who, which hotels, rights and modules.
// A locked session gets only the name for the lock screen.
import { sessionOverview } from '@elisapart/core';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session-any' }, async ({ session }) => ({ data: await sessionOverview(session) }));
