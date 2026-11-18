// Module `knowledge` of the permission catalogue, transcribed from docs/plans/architecture-permissions.md §a+b
// (table "knowledge"), in the document's row order. Change the document first, then this file.
import type { PermissionDef } from './types';

export const knowledgePermissions: readonly PermissionDef[] = [
  {
    key: 'knowledge.read',
    module: 'knowledge',
    meaning: 'Read articles, acknowledge where required (OPS-30)',
    sensitive: false,
    centralOnly: false,
    scopeKind: 'UNIT',
    allowedRecordScopes: ['ALL'],
    requires: [],
    selfApprovalForbidden: false,
    defaults: { SA: 'ALL', LA: 'ALL', EMP: 'ALL' },
  },
  // No default uses OWN, but the document defines it ("own = articles one owns"; §d owner table), so OWN is allowed.
  {
    key: 'knowledge.manage',
    module: 'knowledge',
    meaning: 'Articles and versions of the hotel, local supplements, reviews; own = articles one owns (OPS-31, OQ-92)',
    sensitive: false,
    centralOnly: false,
    scopeKind: 'UNIT',
    allowedRecordScopes: ['ALL', 'OWN'],
    requires: [],
    selfApprovalForbidden: false,
    defaults: { SA: 'ALL', LA: 'ALL' },
  },
  {
    key: 'knowledge.group_publish',
    module: 'knowledge',
    meaning: 'Locked group standards for several or all hotels (OPS-34)',
    sensitive: false,
    centralOnly: true,
    scopeKind: 'UNIT',
    allowedRecordScopes: ['ALL'],
    requires: [],
    selfApprovalForbidden: false,
    defaults: { SA: 'ALL' },
  },
];
