// PUT /api/v1/settings/privacy-contact: the name and e-mail address people see on My data & privacy
// (COM-21; DP-1). Central settings, with history; set on SA-15.
import { setPrivacyContact } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

const body = z.object({ name: z.string().max(120), email: z.string().max(254) });

export const PUT = route({ auth: 'session', body }, async ({ ctx, body }) => ({ data: await setPrivacyContact(ctx, body) }));
