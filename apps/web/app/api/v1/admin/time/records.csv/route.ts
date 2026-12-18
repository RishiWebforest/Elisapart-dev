// GET /api/v1/admin/time/records.csv?unitId&month[&employeeId][&notesOnly] (build step 6, part 3, T-38; ADM-08's
// "Export (CSV)"): the same rows as a file, in the reader's language; every cell guarded against formulas.
import { recordsCsv } from '@elisapart/core';
import { route } from '@/server/route';
import { recordsQuery } from '@/server/time-schemas';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', query: recordsQuery }, async ({ ctx, query }) => {
  const file = await recordsCsv(
    ctx,
    query.unitId,
    query.month,
    { employeeId: query.employeeId, notesOnly: query.notesOnly === 'true' },
    ctx.principal.locale === 'en' ? 'en' : 'de',
  );
  return new Response(new Uint8Array(file.body), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${file.filename}"`,
      'cache-control': 'private, no-store',
    },
  });
});
