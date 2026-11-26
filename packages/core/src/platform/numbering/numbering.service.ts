// Process numbers (PLAT-51; docs/plans/foundation.md X-7): <UNIT>-<TYPE>-<YYYY>-<NNNNN>, e.g.
// POT-REP-2026-00125. Allocated inside the record's own transaction under a row lock, so a rollback
// gives the number back and two requests can never get the same one. The first number of a hotel
// fixes its code for ever (database trigger).
import type { Tx } from '../../db/scope';
import { newId } from '../ids';
import { assertRecordType, type RecordType } from '../registry/record-types';

/** Every process type the portal issues. A type that isn't here doesn't get a number. */
export const PROCESS_TYPES = {
  REP: 'Repair ticket',
  PUR: 'Purchase request',
  EMG: 'Emergency incident',
  CLA: 'Clarification case',
  DMG: 'Damage case',
  COR: 'Time correction',
  CMP: 'Compensatory day',
  GBS: 'Guest complaint',
  VAC: 'Vacation request',
  CPX: 'Investment item',
  TSK: 'Task',
} as const;
export type ProcessType = keyof typeof PROCESS_TYPES;

export interface NumberRequest {
  unitId: string;
  type: ProcessType;
  /** A registered record type (rule X-10). */
  entityType: RecordType;
  entityId: string;
  /** Defaults to now; the year is taken in the unit's time zone. */
  at?: Date;
}

function yearIn(timeZone: string, at: Date): number {
  return Number(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric' }).format(at));
}

export async function allocateProcessNumber(tx: Tx, request: NumberRequest): Promise<string> {
  if (!(request.type in PROCESS_TYPES)) throw new Error(`process type ${String(request.type)} is not registered`);
  assertRecordType(request.entityType);
  let unit = await tx.unit.findUnique({ where: { id: request.unitId }, select: { code: true, timezone: true, codeFixedAt: true } });
  if (!unit) throw new Error(`unit ${request.unitId} is not in scope`);
  if (!unit.codeFixedAt) {
    // N-1 (review 01, F-15): the first number fixes the code. Until then the code may still change,
    // so the unit is locked and read again: a code change that commits meanwhile is in the number,
    // and one that comes after waits and is refused. Once fixed, no lock is needed.
    const locked = await tx.$queryRaw<{ code: string; timezone: string }[]>`
      SELECT code, timezone FROM units WHERE id = ${request.unitId}::uuid FOR NO KEY UPDATE`;
    if (!locked[0]) throw new Error(`unit ${request.unitId} is not in scope`);
    unit = { ...unit, ...locked[0] };
  }
  const year = yearIn(unit.timezone, request.at ?? new Date());

  // One statement: creates the counter at 1 or moves it on, and holds the row lock until commit.
  const rows = await tx.$queryRaw<{ seq: number }[]>`
    INSERT INTO number_sequences (unit_id, type, year, next) VALUES (${request.unitId}::uuid, ${request.type}, ${year}, 2)
    ON CONFLICT (unit_id, type, year) DO UPDATE SET next = number_sequences.next + 1
    RETURNING next - 1 AS seq`;
  const seq = rows[0]?.seq;
  if (!seq) throw new Error('number allocation returned nothing');

  const number = `${unit.code}-${request.type}-${year}-${String(seq).padStart(5, '0')}`;
  await tx.processNumber.create({
    data: {
      id: newId(),
      unitId: request.unitId,
      number,
      type: request.type,
      year,
      seq,
      entityType: request.entityType,
      entityId: request.entityId,
    },
  });
  return number;
}
