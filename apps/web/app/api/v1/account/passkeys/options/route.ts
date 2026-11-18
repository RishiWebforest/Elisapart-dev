// POST /api/v1/account/passkeys/options: start registering a passkey (COM-04). Needs a recent check.
import { passkeyRegistrationOptions } from '@elisapart/core';
import { route } from '@/server/route';

export const POST = route({ auth: 'session-restricted' }, async ({ session }) => ({ data: await passkeyRegistrationOptions(session) }));
