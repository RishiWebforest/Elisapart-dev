// PUT /api/v1/languages/:code adds a language, switched off (LG-2). PATCH switches it on or off, or
// changes its names or direction (LG-3, LG-5). The web app knows which text files it has (LG-1).
import { addLanguage, changeLanguage } from '@elisapart/core';
import { z } from 'zod';
import { shippedCoverage } from '@/i18n/languages';
import { route } from '@/server/route';

const params = z.object({ code: z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/) });
const name = z.string().min(1).max(60);
const direction = z.enum(['LTR', 'RTL']);

export const PUT = route(
  { auth: 'session', params, body: z.object({ name, nativeName: name, direction }) },
  async ({ ctx, params, body }) => ({
    data: await addLanguage(ctx, params.code, body, await shippedCoverage()),
    status: 201,
  }),
);

export const PATCH = route(
  {
    auth: 'session',
    params,
    body: z.object({
      enabled: z.boolean().optional(),
      name: name.optional(),
      nativeName: name.optional(),
      direction: direction.optional(),
    }),
  },
  async ({ ctx, params, body }) => ({ data: await changeLanguage(ctx, params.code, body, await shippedCoverage()) }),
);
