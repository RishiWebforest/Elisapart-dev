// Build step 6, part 2 (docs/plans/time-clock-part2.md): input shapes of the own phone's, the statuses' and the live
// reads' routes. What a person can get wrong (note length, a return or end not after now, a field of the other kind)
// is checked by the services, with a named reason.
import { CORRECTION_CAUSES, CORRECTION_TARGETS, DECISION_OUTCOMES, OWN_ACTIONS, STATUS_KINDS, VISIBILITIES } from '@elisapart/core';
import { z } from 'zod';
import { day } from './admin-schemas';

const moment = z.iso.datetime({ offset: true });

/** A button on the own phone (EMP-04); work start and end are refused by the service with their reason. */
export const ownActionBody = z.object({ unitId: z.uuid(), action: z.enum(OWN_ACTIONS) });

/** A status as EMP-04's sheets send it; the fields of the other kind are refused by the service, not dropped. */
export const statusFields = {
  unitId: z.uuid(),
  kind: z.enum(STATUS_KINDS),
  labelValueId: z.uuid().nullable().optional(),
  note: z.string().max(1000).nullable().optional(),
  expectedReturnAt: moment.nullable().optional(),
  visibility: z.enum(VISIBILITIES).nullable().optional(),
  endsAt: moment.nullable().optional(),
};
export const statusBody = z.object(statusFields);

/** ADM-07's "Status manuell setzen": the same, for a person. */
export const statusForBody = z.object({ ...statusFields, employeeId: z.uuid() });

/** KIO-02's "Status setzen": quick choices in minutes, no note. */
export const kioskStatusBody = z.object({
  ticket: z.string().min(1).max(500),
  kind: z.enum(STATUS_KINDS),
  labelValueId: z.uuid().nullable().optional(),
  returnInMinutes: z.number().int().nullable().optional(),
  visibility: z.enum(VISIBILITIES).nullable().optional(),
  endsInMinutes: z.number().int().nullable().optional(),
});

/** The hotel of a live read. */
export const unitQuery = z.object({ unitId: z.uuid() });

const at = (value: string | null | undefined) => (value == null ? value : new Date(value));

/** The body's moments as dates, for the services. */
export function statusInput<T extends { expectedReturnAt?: string | null; endsAt?: string | null }>(body: T) {
  return { ...body, expectedReturnAt: at(body.expectedReturnAt), endsAt: at(body.endsAt) };
}

// Build step 6, part 3 (docs/plans/time-clock-part3.md), slice 3c: the records' and corrections' routes. The values of
// a correction are JSON with ISO times; their shape per entry is checked by the services (`…invalid`, `time.order`).

/** A month as YYYY-MM. */
export const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'YYYY-MM');
const flag = z.enum(['true', 'false']).optional();
const text = z.string().max(2000);
/** A correction's value: an object of times (`{ at }`, `{ startAt, endAt }`, `{ startAt, endAt, pauses }`). */
const value = z.record(z.string(), z.unknown());

export const monthQuery = z.object({ month });
export const recordsQuery = z.object({ unitId: z.uuid(), month, employeeId: z.uuid().optional(), notesOnly: flag });
export const recordKeyParams = z.object({ recordKey: z.uuid() });

/** EMP-06: a person's request (T-18). */
export const correctionBody = z.object({
  unitId: z.uuid(),
  workDate: day,
  recordKey: z.uuid().nullable().optional(),
  target: z.enum(CORRECTION_TARGETS),
  pauseKey: z.uuid().nullable().optional(),
  requestedValue: value,
  reason: text,
});
/** T-35: completing an automatic request. */
export const completeBody = z.object({ requestedValue: value, reason: text, version: z.number().int().min(1) });
export const versionBody = z.object({ version: z.number().int().min(1) });

/** ADM-10: the decision (T-20, T-21). */
export const decisionBody = z.object({
  outcome: z.enum(DECISION_OUTCOMES),
  approvedValue: value.nullable().optional(),
  cause: z.enum(CORRECTION_CAUSES).nullable().optional(),
  reason: text.nullable().optional(),
  version: z.number().int().min(1),
});

/** ADM-08's "Zeit ändern" (T-24): the record as it shall be; a new key makes a missing day. */
export const editBody = z.object({
  unitId: z.uuid(),
  employeeId: z.uuid().optional(),
  workDate: day.optional(),
  changes: z.object({
    startAt: moment.optional(),
    endAt: moment.nullable().optional(),
    pauses: z
      .array(z.object({ pauseKey: z.uuid().optional(), startAt: moment, endAt: moment.nullable() }))
      .max(20)
      .optional(),
    remove: z.boolean().optional(),
  }),
  cause: z.enum(CORRECTION_CAUSES),
  reason: text,
  version: z.number().int().min(1).optional(),
});

export const correctionsQuery = z.object({
  unitId: z.uuid(),
  month,
  state: z.enum(['OPEN', 'DECIDED', 'WITHDRAWN']).optional(),
  employeeId: z.uuid().optional(),
  automaticOnly: flag,
});
export const departmentQuery = z.object({ unitId: z.uuid(), month });

// ── Part 4 (docs/plans/time-clock-part4.md): ADM-18's hotel cards and the review of a phone's sending ──

/** ADM-18: the hotel and the year of its holidays. */
export const settingsQuery = z.object({ unitId: z.uuid(), year: z.coerce.number().int() });

/** T-44: a hotel's own day; with the version it is changed, without it is added (the same id twice is one day). */
export const holidayBody = z.object({
  unitId: z.uuid(),
  date: day,
  name: z.string().max(200),
  halfDay: z.boolean(),
  version: z.number().int().min(1).optional(),
});
export const holidaySwitchBody = z.object({ on: z.boolean(), version: z.number().int().min(1) });

/** T-46: home office for a person in the hotel; taking it away needs a reason (checked by the service). */
export const homeOfficeBody = z.object({ unitId: z.uuid(), allowed: z.boolean(), reason: z.string().max(1000).optional() });

/** T-47: the hotel's confirmation deadline, or back to Central's. */
export const deadlineBody = z.object({
  unitId: z.uuid(),
  mode: z.string().max(40).optional(),
  hours: z.number().int().nullable().optional(),
  central: z.boolean().optional(),
});
