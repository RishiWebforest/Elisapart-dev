// POST /api/v1/auth/passkey/options: start a passkey sign-in (COM-01). No user name is asked.
import { passkeySignInOptions } from '@elisapart/core';
import { route } from '@/server/route';

export const POST = route({ auth: 'public' }, async () => ({ data: await passkeySignInOptions() }));
