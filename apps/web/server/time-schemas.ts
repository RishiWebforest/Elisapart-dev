// Build step 6, part 2 (docs/plans/time-clock-part2.md): input shapes of the own phone's, the statuses' and the live
// reads' routes. What a person can get wrong (note length, a return or end not after now, a field of the other kind)
// is checked by the services, with a named reason.
import { OWN_ACTIONS, STATUS_KINDS, VISIBILITIES } from '@elisapart/core';
import { z } from 'zod';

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
