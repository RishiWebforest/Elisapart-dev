// Shapes of the permission catalogue (docs/plans/architecture-permissions.md). The catalogue lives in
// code, one file per module, and is seeded into the permissions, roles and role_permissions tables
// by a migration-time seed. Named people are never in code (PLAT-80).

export const MODULE_KEYS = [
  'platform',
  'admin',
  'hr',
  'tasks',
  'roster',
  'time',
  'absence',
  'max',
  'payroll',
  'accounting',
  'budget',
  'purchasing',
  'stock',
  'technology',
  'contracts',
  'notices',
  'knowledge',
  'meetings',
  'training',
  'conversations',
  'complaints',
  'media',
  'reports',
  'emergency',
] as const;
export type ModuleKey = (typeof MODULE_KEYS)[number];

/** Shared services without a stage: they have no unit_modules row and are always available. */
export const ALWAYS_ON_MODULES: readonly ModuleKey[] = ['platform', 'admin'];
/**
 * Modules with stages (Test, Pilot, Production) that can never be OFF (decision D-2, 19 Nov 2026).
 * A unit without their row (units from before the decision, test fixtures) counts them as live.
 */
export const NEVER_OFF_MODULES: readonly ModuleKey[] = ['hr', 'tasks'];

export const PROFILES = ['SA', 'LA', 'DH', 'EMP', 'AST', 'OWN', 'PO', 'TO', 'SUP'] as const;
export type Profile = (typeof PROFILES)[number];

/** Matrix cells: ✓ = ALL, dept = DEPARTMENT, own = OWN, read = SUMMARY. */
export const RECORD_SCOPES = ['ALL', 'DEPARTMENT', 'OWN', 'SUMMARY'] as const;
export type RecordScope = (typeof RECORD_SCOPES)[number];

export interface PermissionDef {
  /** `module.action`, e.g. `hr.salary_view`. */
  key: `${ModuleKey}.${string}`;
  module: ModuleKey;
  /** The "Meaning" column, in English. German texts for the rights editor come with SA-05 (step 1b). */
  meaning: string;
  /** Flag S. */
  sensitive: boolean;
  /** Flag C: only a holder of admin.rights_cross_property may grant it. */
  centralOnly: boolean;
  /** Flag G = 'GROUP': effective only from a GROUP_WIDE grant. Otherwise 'UNIT'. */
  scopeKind: 'UNIT' | 'GROUP';
  /** Record scopes that make sense for the key. Always includes every scope used in `defaults`. */
  allowedRecordScopes: readonly RecordScope[];
  /** Prerequisite permission keys. */
  requires: readonly string[];
  /** Decisions on one's own request are refused. */
  selfApprovalForbidden: boolean;
  /** Default profiles: only the profiles that hold the key, with their record scope. */
  defaults: Partial<Record<Profile, RecordScope>>;
}

export const MASK_STYLES = ['REPLACEMENT_TEXT', 'HIDE_COLUMN', 'CHANGED_ONLY'] as const;
export type MaskStyle = (typeof MASK_STYLES)[number];

export const FIELD_CATEGORIES = [
  'SALARY',
  'BANK',
  'DISCIPLINARY',
  'PERSONNEL_INTERNAL',
  'LEADERSHIP_NOTE',
  'HEALTH',
  'PAYROLL',
  'BONUS',
  'SECURITY',
] as const;
export type FieldCategory = (typeof FIELD_CATEGORIES)[number];

/** Who may see a protected value. */
export type RevealRule =
  /** Holders of every key in allOf; with recordScope, the first key must be held with that scope. */
  | { kind: 'PERMISSIONS'; allOf: readonly string[]; recordScope?: RecordScope }
  /** Never serialised, for anyone (hashes, tokens). */
  | { kind: 'NOBODY' }
  /** Old and new values in the audit log: the rule of the field that was changed applies. */
  | { kind: 'AS_AUDITED_FIELD' };

/** A maskable field (architecture-permissions.md §c; area 01 ProtectedField). */
export interface ProtectedFieldDef {
  /** e.g. `hr.employee.salary`. */
  key: string;
  /** Prisma model the serialiser filters; the model may not exist yet (it arrives with its module). */
  entityName: string;
  /** Columns or JSON paths covered; ['*'] = the whole row. */
  fieldPaths: readonly string[];
  /** null only for the audit-values rule, which takes the category of the audited field. */
  category: FieldCategory | null;
  reveal: RevealRule;
  editPermissionKey: string | null;
  /** The data subject sees their own value. */
  selfVisible: boolean;
  maskStyle: MaskStyle;
  /** Every reveal is written to the sensitive-access log. */
  logAccess: boolean;
  /** One line from the "Module · entity.field(s)" column, for the rights editor. */
  meaning: string;
  /**
   * What everyone who sees the record gets of the hidden value (review 05 fixes, part 5): bank details show
   * their last four characters to everyone who sees the record (rule E-15). The rights editor says so.
   */
  shownWhenHidden?: 'LAST_FOUR';
}
