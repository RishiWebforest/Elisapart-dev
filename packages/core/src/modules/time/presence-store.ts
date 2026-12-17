// Build step 6, part 2 (T-13, T-32): the rows of a person's live status, for the services that end one (a new status,
// "end", work end, the portal's closing, the minute job). Lock order: whoever calls holds the person (`lockEmployee`)
// and has read the session's record rows; the status rows come last. A temporary status whose end time has passed
// counts as ended: whatever meets it first writes its end as it ran out (at its end time).
import type { Tx } from '../../db/scope';

export type StatusEndReason = 'ENDED' | 'REPLACED' | 'WORK_END';

export async function openStatusRow(tx: Tx, unitId: string, employeeId: string) {
  return tx.presenceStatusEntry.findFirst({ where: { unitId, employeeId, endedAt: null } });
}

export type StatusRow = NonNullable<Awaited<ReturnType<typeof openStatusRow>>>;

/** Whether an open row still counts at `at` (a temporary status past its end time does not). */
export const stillOpen = (row: Pick<StatusRow, 'endsAt'>, at: Date) => row.endsAt === null || row.endsAt > at;

/**
 * Ends the person's open status in the hotel at `at`, never before it started. One that ran out before `at` is ended
 * as run out at its end time, by nobody. Returns the row as it was, or null when none was open.
 */
export async function endOpenStatus(
  tx: Tx,
  unitId: string,
  employeeId: string,
  at: Date,
  reason: StatusEndReason,
  endedById: string | null,
): Promise<StatusRow | null> {
  const open = await openStatusRow(tx, unitId, employeeId);
  if (!open) return null;
  const ranOut = !stillOpen(open, at);
  // Still open when written: the minute job may have written its run-out meanwhile (it takes no person's lock).
  await tx.presenceStatusEntry.updateMany({
    where: { id: open.id, endedAt: null },
    data: {
      endedAt: ranOut ? open.endsAt : at < open.startsAt ? open.startsAt : at,
      endReason: ranOut ? 'RAN_OUT' : reason,
      endedById: ranOut ? null : endedById,
      version: { increment: 1 },
    },
  });
  return open;
}
