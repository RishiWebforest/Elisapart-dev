// GET /api/v1/account/security: the person's own passkeys, password state, sessions and devices (COM-04).
import { accountSecurity } from '@elisapart/core';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session-restricted' }, async ({ session }) => ({ data: await accountSecurity(session) }));
