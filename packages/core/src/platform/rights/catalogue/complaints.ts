// Module `complaints` of the permission catalogue, transcribed from docs/plans/architecture-permissions.md §a+b
// (table "complaints"), in the document's row order. Change the document first, then this file.
import type { PermissionDef } from './types';

export const complaintsPermissions: readonly PermissionDef[] = [
  {
    key: 'complaints.create',
    module: 'complaints',
    meaning: 'Record a guest complaint, unless removed per user (CCM-03, OQ-111)',
    sensitive: false,
    centralOnly: false,
    scopeKind: 'UNIT',
    allowedRecordScopes: ['ALL'],
    requires: [],
    selfApprovalForbidden: false,
    defaults: { SA: 'ALL', LA: 'ALL', EMP: 'ALL' },
  },
  {
    key: 'complaints.view',
    module: 'complaints',
    meaning:
      'Complaints; own = attributed to me (case, outcome, MAX flag), or recorded by me (without attribution and outcome) (CCM-03, OQ-98)',
    sensitive: false,
    centralOnly: false,
    scopeKind: 'UNIT',
    allowedRecordScopes: ['ALL', 'DEPARTMENT', 'OWN'],
    requires: [],
    selfApprovalForbidden: false,
    defaults: { SA: 'ALL', LA: 'ALL', DH: 'DEPARTMENT', EMP: 'OWN' },
  },
  {
    key: 'complaints.manage',
    module: 'complaints',
    meaning: 'Process, attribute, remedies, confirm for MAX, create ticket/task (CCM-04, CCM-05, CCM-07)',
    sensitive: false,
    centralOnly: false,
    scopeKind: 'UNIT',
    allowedRecordScopes: ['ALL'],
    requires: [],
    selfApprovalForbidden: false,
    defaults: { SA: 'ALL', LA: 'ALL' },
  },
  {
    key: 'complaints.leadership_note_view',
    module: 'complaints',
    meaning: 'Read/write the leadership note (OQ-98); access logged',
    sensitive: false,
    centralOnly: false,
    scopeKind: 'UNIT',
    allowedRecordScopes: ['ALL', 'DEPARTMENT'],
    requires: [],
    selfApprovalForbidden: false,
    defaults: { SA: 'ALL', LA: 'ALL', DH: 'DEPARTMENT' },
  },
];
