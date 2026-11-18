// POST /api/v1/auth/unlock/passkey/options: unlock a locked session (COM-03) with the person's own passkey.
import { passkeyReauthOptions } from '@elisapart/core';
import { route } from '@/server/route';

export const POST = route({ auth: 'session-any' }, async ({ session }) => ({ data: await passkeyReauthOptions(session) }));
