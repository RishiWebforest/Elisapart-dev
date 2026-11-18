// The nine standard profiles (architecture-permissions.md §a+b) and the seeded custom role
// GROUP_MANAGER (area 01, gap 5). A standard role's permissions are the catalogue's defaults for its
// profile and are locked for the app; custom roles are created by the Super Admin (SA-06).
import type { Profile, RecordScope } from './types';

export type AccountKind = 'INTERNAL' | 'PAYROLL_OFFICE' | 'TAX_OFFICE' | 'OWNER_INVESTOR' | 'SUPPORT';

export interface RoleDef {
  key: string;
  /** Set for the standard profiles; null for a seeded custom role. */
  profile: Profile | null;
  /** Names as on the approved screens (design/03-ui-strings.md). */
  name: { de: string; en: string };
  /** Least privilege (AUTH-06): which account kinds may hold the role. */
  allowedAccountKinds: readonly AccountKind[];
  /** Scopes beyond one unit (group, all hotels, group-wide) are possible for group roles only. */
  allowsGroupScopes: boolean;
  /** Custom roles only: the profile it starts from, and what it adds. */
  basedOn?: Profile;
  extra?: Readonly<Record<string, RecordScope>>;
}

export const STANDARD_ROLES: readonly RoleDef[] = [
  { key: 'SA', profile: 'SA', name: { de: 'Super Admin', en: 'Super admin' }, allowedAccountKinds: ['INTERNAL'], allowsGroupScopes: true },
  {
    key: 'LA',
    profile: 'LA',
    name: { de: 'Hotelleitung', en: 'Hotel director' },
    allowedAccountKinds: ['INTERNAL'],
    allowsGroupScopes: false,
  },
  {
    key: 'DH',
    profile: 'DH',
    name: { de: 'Abteilungsleitung', en: 'Department head' },
    allowedAccountKinds: ['INTERNAL'],
    allowsGroupScopes: false,
  },
  { key: 'EMP', profile: 'EMP', name: { de: 'Mitarbeiter', en: 'Employee' }, allowedAccountKinds: ['INTERNAL'], allowsGroupScopes: false },
  {
    key: 'AST',
    profile: 'AST',
    name: { de: 'Interne Assistenz', en: 'Internal assistant' },
    allowedAccountKinds: ['INTERNAL'],
    allowsGroupScopes: false,
  },
  {
    key: 'OWN',
    profile: 'OWN',
    name: { de: 'Eigentümer', en: 'Owner' },
    allowedAccountKinds: ['INTERNAL', 'OWNER_INVESTOR'],
    allowsGroupScopes: true,
  },
  {
    key: 'PO',
    profile: 'PO',
    name: { de: 'Lohnbüro', en: 'Payroll office' },
    allowedAccountKinds: ['PAYROLL_OFFICE'],
    allowsGroupScopes: false,
  },
  { key: 'TO', profile: 'TO', name: { de: 'Steuerbüro', en: 'Tax office' }, allowedAccountKinds: ['TAX_OFFICE'], allowsGroupScopes: false },
  // Support access may be granted for more than one unit (SA-25); the grant carries the scope.
  {
    key: 'SUP',
    profile: 'SUP',
    name: { de: 'Technischer Support', en: 'Technical support' },
    allowedAccountKinds: ['SUPPORT'],
    allowsGroupScopes: true,
  },
];

/** Created once by the seed and then owned by the Super Admin: the seed never overwrites its rights. */
export const SEEDED_CUSTOM_ROLES: readonly RoleDef[] = [
  {
    key: 'GROUP_MANAGER',
    profile: null,
    name: { de: 'Gruppenleitung', en: 'Group manager' },
    allowedAccountKinds: ['INTERNAL'],
    allowsGroupScopes: true,
    basedOn: 'LA',
    extra: { 'reports.group_compare': 'ALL', 'reports.group_open_items': 'ALL' },
  },
];
