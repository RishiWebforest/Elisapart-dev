// Module `contracts` of the permission catalogue, transcribed from docs/plans/architecture-permissions.md §a+b
// (table "contracts"), in the document's row order. Change the document first, then this file.
import type { PermissionDef } from './types';

export const contractsPermissions: readonly PermissionDef[] = [
  {
    key: 'contracts.view',
    module: 'contracts',
    meaning: 'Contract register and detail; read = register row only (OQ-93)',
    sensitive: false,
    centralOnly: false,
    scopeKind: 'UNIT',
    allowedRecordScopes: ['ALL', 'SUMMARY'],
    requires: [],
    selfApprovalForbidden: false,
    defaults: { SA: 'ALL', LA: 'ALL', OWN: 'SUMMARY' },
  },
  {
    key: 'contracts.manage',
    module: 'contracts',
    meaning: 'Contracts of the hotel, versions, cost history, "include in forecast" (CCM-09…12, OQ-17)',
    sensitive: false,
    centralOnly: false,
    scopeKind: 'UNIT',
    allowedRecordScopes: ['ALL'],
    requires: [],
    selfApprovalForbidden: false,
    defaults: { SA: 'ALL', LA: 'ALL' },
  },
  {
    key: 'contracts.group_manage',
    module: 'contracts',
    meaning: 'Group-wide/framework contracts covering several hotels (OQ-94)',
    sensitive: false,
    centralOnly: true,
    scopeKind: 'UNIT',
    allowedRecordScopes: ['ALL'],
    requires: [],
    selfApprovalForbidden: false,
    defaults: { SA: 'ALL' },
  },
  {
    key: 'contracts.damage_cases_manage',
    module: 'contracts',
    meaning: 'Insurance/damage case files (CCM-13)',
    sensitive: false,
    centralOnly: false,
    scopeKind: 'UNIT',
    allowedRecordScopes: ['ALL'],
    requires: [],
    selfApprovalForbidden: false,
    defaults: { SA: 'ALL', LA: 'ALL' },
  },
];
