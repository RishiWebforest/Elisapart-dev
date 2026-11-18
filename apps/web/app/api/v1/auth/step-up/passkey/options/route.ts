// POST /api/v1/auth/step-up/passkey/options: confirm before a critical action with the person's own passkey.
import { passkeyReauthOptions } from '@elisapart/core';
import { route } from '@/server/route';

export const POST = route({ auth: 'session-restricted' }, async ({ session }) => ({ data: await passkeyReauthOptions(session) }));
