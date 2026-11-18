// Module `media` of the permission catalogue, transcribed from docs/plans/architecture-permissions.md §a+b
// (table "media"), in the document's row order. Change the document first, then this file.
import type { PermissionDef } from './types';

export const mediaPermissions: readonly PermissionDef[] = [
  {
    key: 'media.view',
    module: 'media',
    meaning: 'Media of own units; pick from other modules (CCM-15, CCM-16)',
    sensitive: false,
    centralOnly: false,
    scopeKind: 'UNIT',
    allowedRecordScopes: ['ALL'],
    requires: [],
    selfApprovalForbidden: false,
    defaults: { SA: 'ALL', LA: 'ALL' },
  },
  {
    key: 'media.manage',
    module: 'media',
    meaning: 'Upload, categorise, tag, mark old (CCM-14, CCM-16)',
    sensitive: false,
    centralOnly: false,
    scopeKind: 'UNIT',
    allowedRecordScopes: ['ALL'],
    requires: [],
    selfApprovalForbidden: false,
    defaults: { SA: 'ALL', LA: 'ALL' },
  },
  {
    key: 'media.share',
    module: 'media',
    meaning: 'Download packages and temporary share links (CCM-17)',
    sensitive: false,
    centralOnly: false,
    scopeKind: 'UNIT',
    allowedRecordScopes: ['ALL'],
    requires: [],
    selfApprovalForbidden: false,
    defaults: { SA: 'ALL', LA: 'ALL' },
  },
  {
    key: 'media.central_manage',
    module: 'media',
    meaning: 'Central/group media and multi-hotel assignment (CCM-15)',
    sensitive: false,
    centralOnly: true,
    scopeKind: 'UNIT',
    allowedRecordScopes: ['ALL'],
    requires: [],
    selfApprovalForbidden: false,
    defaults: { SA: 'ALL' },
  },
];
