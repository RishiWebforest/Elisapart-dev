// Request schemas shared by the admin routes of slice 1b.
import { z } from 'zod';

/**
 * A calendar day as YYYY-MM-DD (rule DT-1). The years are the ones the date fields take
 * (`lib/day-input.ts`): a day the database cannot hold, like one in the year 0000, is refused here
 * (review 03, F-15).
 */
export const day = z.iso
  .date()
  // Text that is no date at all is already named by the check before; this one is about the year only.
  .refine((value) => !/^\d{4}-\d{2}-\d{2}$/.test(value) || (value >= '1900-01-01' && value <= '2200-12-31'), {
    message: 'Not a day the portal keeps',
  });
export const unitCode = z.string().regex(/^[A-Z]{3}$/, 'three capital letters');
export const hexColour = z.string().regex(/^#[0-9A-Fa-f]{6}$/, '#RRGGBB');
export const reason = z.string().trim().min(1).max(500);
export const stage = z.enum(['OFF', 'TEST', 'PILOT', 'PRODUCTION']);
export const unitRowParams = z.object({ id: z.uuid(), row: z.string().regex(/^[a-z-]{2,40}$/) });

// Users, rights and roles (slice 1b-2).
export const optionalReason = z.string().trim().max(500).optional();
export const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
export const personName = z.string().trim().min(1).max(80);
export const accountKind = z.enum(['INTERNAL', 'PAYROLL_OFFICE', 'TAX_OFFICE', 'OWNER_INVESTOR', 'SUPPORT']);
/** Where a role or right applies. A unit group is not offered (decision D-10). */
export const scopeType = z.enum(['UNIT', 'ALL_HOTELS', 'GROUP_WIDE']);
export const scope = { scopeType, scopeUnitId: z.uuid().nullable().optional() };
export const permissionKey = z.string().regex(/^[a-z]+\.[a-z0-9_]+$/);
export const recordScope = z.enum(['ALL', 'DEPARTMENT', 'OWN', 'SUMMARY']);
export const roleAssignment = z.object({
  roleId: z.uuid(),
  ...scope,
  validFrom: day.optional(),
  validTo: day.nullable().optional(),
  reason: optionalReason,
  /** Held "acting" (decision D-9). */
  acting: z.boolean().optional(),
});
export const assignmentParams = z.object({ id: z.uuid(), aid: z.uuid() });
export const overrideParams = z.object({ id: z.uuid(), oid: z.uuid() });
/** The same for PUT, which creates the row: its own id must be a UUID version 7 (X-4). */
export const newAssignmentParams = z.object({ id: z.uuid(), aid: z.uuidv7() });
export const newOverrideParams = z.object({ id: z.uuid(), oid: z.uuidv7() });
