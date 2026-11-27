// The sources of My Approvals (slice 2e, decision D-9): one entry per kind of thing that waits for a
// formal decision. A module that hands its approvals to My Approvals adds its source here: the right that
// decides it (held in the request's hotel, or at group level), the record type, and the page or drawer
// that decides it. In this slice: the review of a hotel's local list value (master data, 2a D-9).
import type { RecordType } from '../registry/record-types';

export interface ApprovalSource {
  key: string;
  /** Who may decide: holders of this right. */
  right: string;
  /** Where the right is held: at group level (a central decision) or in the request's hotel. */
  level: 'group' | 'unit';
  recordType: RecordType;
  /** AP-6: whether the person who asked may decide it too (D-11). */
  ownAllowed: boolean;
}

export const APPROVAL_SOURCES = {
  'masterdata.local-value': {
    key: 'masterdata.local-value',
    right: 'admin.master_data_central',
    level: 'group',
    recordType: 'MasterValue',
    // The list-value review allows it: a Super Admin may also have added the hotel's value.
    ownAllowed: true,
  },
} as const satisfies Record<string, ApprovalSource>;

export type ApprovalSourceKey = keyof typeof APPROVAL_SOURCES;
export const APPROVAL_SOURCE_KEYS = Object.keys(APPROVAL_SOURCES) as ApprovalSourceKey[];
export const isApprovalSource = (key: string): key is ApprovalSourceKey => Object.hasOwn(APPROVAL_SOURCES, key);
