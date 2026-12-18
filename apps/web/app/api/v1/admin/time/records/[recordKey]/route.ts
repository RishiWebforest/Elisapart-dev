// GET /api/v1/admin/time/records/:recordKey (build step 6, part 3; ADM-08's day sheet): every version, the pauses, the
// record's corrections, for who sees all the hotel's records; else "not found".
// PUT /api/v1/admin/time/records/:recordKey (T-24, "Zeit ändern"): who may change records changes this one with a cause
// and a reason, with its version; a new key makes a missing day (`employeeId`, `workDate`).
import { editRecord, recordDay, type EditRecordInput } from '@elisapart/core';
import { route } from '@/server/route';
import { editBody, recordKeyParams } from '@/server/time-schemas';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', params: recordKeyParams }, async ({ ctx, params }) => ({
  data: await recordDay(ctx, params.recordKey),
}));

export const PUT = route({ auth: 'session', params: recordKeyParams, body: editBody }, async ({ ctx, params, body }) => ({
  data: await editRecord(ctx, params.recordKey, body as EditRecordInput),
}));
