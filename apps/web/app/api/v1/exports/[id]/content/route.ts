// GET /api/v1/exports/:id/content (slice 2d, EX-4): the export's file, for the person who asked, while it
// is kept. A person's data export (slice 2g) is a ZIP. Always a download that the browser never shows inside the portal.
import { exportContent, logPersonDownload } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const params = z.object({ id: z.string().max(64) });

/** RFC 6266: an ASCII fallback and the real name. */
function disposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export const GET = route({ auth: 'session', params }, async ({ ctx, params }) => {
  const file = await exportContent(ctx, params.id);
  // Slice 2g (DX-5): a person's data export is logged at each download, in the person's access log too.
  await logPersonDownload(ctx, params.id);
  return new Response(new Uint8Array(file.bytes), {
    headers: {
      'content-type': file.contentType,
      'content-length': String(file.bytes.length),
      'content-disposition': disposition(file.fileName),
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'cache-control': 'private, no-store',
    },
  });
});
