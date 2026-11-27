// GET /api/v1/files/:id/versions/:no/content: the original of a version as a download (slice 2c, FL-4,
// FL-5, FL-9). Rights are checked on every request (decision D-4); each download is written to the
// access log. The answer is always a download that the browser never runs or shows inside the portal.
import { openVersion } from '@elisapart/core';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const params = z.object({ id: z.uuid(), no: z.coerce.number().int().min(1).max(100_000) });

/** RFC 6266: an ASCII fallback and the real name, so umlauts survive. */
function disposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export const GET = route({ auth: 'session', params }, async ({ ctx, params }) => {
  const content = await openVersion(ctx, params.id, params.no);
  return new Response(Readable.toWeb(content.stream) as ReadableStream, {
    headers: {
      'content-type': content.mime,
      'content-length': String(content.sizeBytes),
      'content-disposition': disposition(content.fileName),
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'cache-control': 'private, no-store',
    },
  });
});
