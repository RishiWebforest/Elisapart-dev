// Module `stock` of the permission catalogue, transcribed from docs/plans/architecture-permissions.md §a+b
// (table "stock"), in the document's row order. Change the document first, then this file.
import type { PermissionDef } from './types';

export const stockPermissions: readonly PermissionDef[] = [
  {
    key: 'stock.view',
    module: 'stock',
    meaning: 'Tracked items and stock levels',
    sensitive: false,
    centralOnly: false,
    scopeKind: 'UNIT',
    allowedRecordScopes: ['ALL'],
    requires: [],
    selfApprovalForbidden: false,
    defaults: { SA: 'ALL', LA: 'ALL', EMP: 'ALL' },
  },
  {
    key: 'stock.movement_record',
    module: 'stock',
    meaning: 'Record consumption, sale, breakage (PUR-16, PUR-17)',
    sensitive: false,
    centralOnly: false,
    scopeKind: 'UNIT',
    allowedRecordScopes: ['ALL'],
    requires: [],
    selfApprovalForbidden: false,
    defaults: { SA: 'ALL', LA: 'ALL', EMP: 'ALL' },
  },
  {
    key: 'stock.items_manage',
    module: 'stock',
    meaning: 'Tracked items, minimums, locations, expected-use rules (PUR-15, PUR-19)',
    sensitive: false,
    centralOnly: false,
    scopeKind: 'UNIT',
    allowedRecordScopes: ['ALL'],
    requires: [],
    selfApprovalForbidden: false,
    defaults: { SA: 'ALL', LA: 'ALL' },
  },
  {
    key: 'stock.count',
    module: 'stock',
    meaning: 'Inventory count with difference note (PUR-18)',
    sensitive: false,
    centralOnly: false,
    scopeKind: 'UNIT',
    allowedRecordScopes: ['ALL'],
    requires: [],
    selfApprovalForbidden: false,
    defaults: { SA: 'ALL', LA: 'ALL' },
  },
];
