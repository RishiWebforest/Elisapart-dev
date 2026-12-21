// The sources of My Approvals (slice 2e, decision D-9): one entry per kind of thing that waits for a
// formal decision. A module that hands its approvals to My Approvals adds its source here: the right that
// decides it (held in the request's hotel, or at group level), the record type, and the page or drawer
// that decides it. In this slice: the review of a hotel's local list value (master data, 2a D-9); step 6 part 3 adds
// the time correction.
import type { ModuleKey } from '../rights/catalogue/types';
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
  /**
   * T-39 (step 6 part 3): routed by the record's department: a holder with the right for the whole hotel (ALL) sees
   * it, a head (DEPARTMENT) only for a department they head today. Without it any holder in the hotel sees it.
   */
  byDepartment?: boolean;
  /** T-39: never shown, counted or told to the person it is about (`subject_employee_id`), whoever asked. */
  notToSubject?: boolean;
  /**
   * Review 11 F-07 (R-4): the module the source belongs to. Its requests are listed, counted, told and decided only
   * where the module is usable for the reader in that hotel (the stage rules of `authorize`); where it is off, a
   * request still opens to read and is decided by nobody.
   */
  module?: ModuleKey;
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
  // Step 6 part 3 (T-39): a time correction waits for the hotel's management or the head of the record's department;
  // never for the person it is about (also an automatic one, which nobody asked for).
  'time.correction': {
    key: 'time.correction',
    right: 'time.correction_decide',
    level: 'unit',
    recordType: 'CorrectionRequest',
    ownAllowed: false,
    byDepartment: true,
    notToSubject: true,
    module: 'time',
  },
} as const satisfies Record<string, ApprovalSource>;

export type ApprovalSourceKey = keyof typeof APPROVAL_SOURCES;
export const APPROVAL_SOURCE_KEYS = Object.keys(APPROVAL_SOURCES) as ApprovalSourceKey[];
export const isApprovalSource = (key: string): key is ApprovalSourceKey => Object.hasOwn(APPROVAL_SOURCES, key);
