// GET /api/v1/problem-reports/:id/screenshot: the screenshot of a report, for system administration only
// (COM-22; RP-5). Shown as a picture, never run.
import { problemReportScreenshot } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', params: z.object({ id: z.uuid() }) }, async ({ ctx, params }) => {
  const file = await problemReportScreenshot(ctx, params.id);
  return new Response(new Uint8Array(file.bytes), {
    headers: {
      'content-type': file.contentType,
      'content-disposition': `inline; filename="${file.fileName}"`,
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; img-src 'self'; sandbox",
      'cache-control': 'private, no-store',
    },
  });
});
