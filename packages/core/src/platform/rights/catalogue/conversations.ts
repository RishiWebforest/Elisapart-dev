// Module `conversations` of the permission catalogue, transcribed from docs/plans/architecture-permissions.md §a+b
// (table "conversations"), in the document's row order. Change the document first, then this file.
import type { PermissionDef } from './types';

export const conversationsPermissions: readonly PermissionDef[] = [
  {
    key: 'conversations.view',
    module: 'conversations',
    meaning: 'Official conversation notes; own = acknowledge and comment (HR-18)',
    sensitive: false,
    centralOnly: false,
    scopeKind: 'UNIT',
    allowedRecordScopes: ['ALL', 'DEPARTMENT', 'OWN'],
    requires: [],
    selfApprovalForbidden: false,
    defaults: { SA: 'ALL', LA: 'ALL', DH: 'DEPARTMENT', EMP: 'OWN' },
  },
  {
    key: 'conversations.manage',
    module: 'conversations',
    meaning: 'Record conversations, goals, development actions (HR-17, HR-20)',
    sensitive: false,
    centralOnly: false,
    scopeKind: 'UNIT',
    allowedRecordScopes: ['ALL', 'DEPARTMENT'],
    requires: [],
    selfApprovalForbidden: false,
    defaults: { SA: 'ALL', LA: 'ALL', DH: 'DEPARTMENT' },
  },
  {
    key: 'conversations.confidential_view',
    module: 'conversations',
    meaning:
      'All confidential leadership notes in scope. Readers of a single note come from its audience list (RecordAccessGrant; default author + hotel director, decision 2 Nov 2026)',
    sensitive: true,
    centralOnly: false,
    scopeKind: 'UNIT',
    allowedRecordScopes: ['ALL'],
    requires: [],
    selfApprovalForbidden: false,
    defaults: { SA: 'ALL' },
  },
];
