// GET /api/v1/languages: the languages of the portal with direction, on or off, default and how much is
// translated (SA-23; LG-4, LG-6).
import { listLanguages } from '@elisapart/core';
import { shippedCoverage } from '@/i18n/languages';
import { route } from '@/server/route';

export const GET = route({ auth: 'session' }, async ({ ctx }) => ({ data: await listLanguages(ctx, await shippedCoverage()) }));
