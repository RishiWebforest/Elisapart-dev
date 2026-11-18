// Module `meetings` of the permission catalogue, transcribed from docs/plans/architecture-permissions.md §a+b
// (table "meetings"), in the document's row order. Change the document first, then this file.
import type { PermissionDef } from './types';

export const meetingsPermissions: readonly PermissionDef[] = [
  {
    key: 'meetings.view',
    module: 'meetings',
    meaning: "Meetings; own = I'm a participant or recipient; approved protocol, transcript only if released (OQ-100)",
    sensitive: false,
    centralOnly: false,
    scopeKind: 'UNIT',
    allowedRecordScopes: ['ALL', 'OWN'],
    requires: [],
    selfApprovalForbidden: false,
    defaults: { SA: 'ALL', LA: 'ALL', EMP: 'OWN' },
  },
  {
    key: 'meetings.lead',
    module: 'meetings',
    meaning: 'Create and lead meetings, recording with consent, protocol approval, AI task confirmation (OPS-10…16)',
    sensitive: false,
    centralOnly: false,
    scopeKind: 'UNIT',
    allowedRecordScopes: ['ALL', 'DEPARTMENT'],
    requires: [],
    selfApprovalForbidden: false,
    defaults: { SA: 'ALL', LA: 'ALL', DH: 'DEPARTMENT' },
  },
  {
    key: 'meetings.transcript_view',
    module: 'meetings',
    meaning: 'Full transcripts of meetings in scope',
    sensitive: false,
    centralOnly: false,
    scopeKind: 'UNIT',
    allowedRecordScopes: ['ALL'],
    requires: [],
    selfApprovalForbidden: false,
    defaults: { SA: 'ALL', LA: 'ALL' },
  },
];
