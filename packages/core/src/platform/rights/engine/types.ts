// Shapes of the rights engine (docs/plans/architecture-permissions.md §d; foundation plan B2).
import type { RecordScope } from '../catalogue/types';

export type AccountKind = 'INTERNAL' | 'PAYROLL_OFFICE' | 'TAX_OFFICE' | 'OWNER_INVESTOR' | 'SUPPORT' | 'SYSTEM';

export interface Principal {
  userId: string;
  kind: AccountKind;
  employeeId: string | null;
  displayName: string;
  locale: string;
}

/** What one permission is worth for a person in one unit (or at group level). */
export interface GrantInfo {
  /** Record scopes granted, unioned over every source. */
  scopes: RecordScope[];
  /** Per-subject denies: records of these employees are excluded for this key. */
  deniedSubjects: string[];
  /** Prerequisite permissions that are not effective; non-empty means the key does not count. */
  missing: string[];
  /** Set when the key comes only from standing in for someone (step 3). */
  actingFor?: string;
}

export type GrantMap = Map<string, GrantInfo>;

export interface EffectiveGrants {
  /** unitId → permission key → grant. */
  units: Map<string, GrantMap>;
  /** Group-level keys (scopeKind GROUP), effective only from a GROUP_WIDE grant. */
  group: GrantMap;
  /** Every unit the person's grants cover: the scope of the request. */
  unitIds: string[];
  /** The person holds a GROUP_WIDE grant: central rows and group-level functions. */
  groupLevel: boolean;
  /**
   * Unit-level keys that come from a GROUP_WIDE source. Only these reach "the whole group" for
   * records that belong to no hotel (accounts, sessions): holding some other group-wide grant
   * does not widen a right held in single hotels (review 01, F-01).
   */
  groupWideKeys?: ReadonlySet<string>;
  unitTypes: Map<string, 'HOTEL' | 'CENTRAL'>;
  /** The earliest end among the grants counted here (ms since 1970); a cached copy is not used past it (R-18). */
  validUntil?: number;
  /**
   * Review 08, F-23: the rights version of each person this one stands in for, when the grants were computed; a cached
   * copy is not used once one of them changed (a right taken from the person stood in for stops passing at once).
   */
  actingForVersions?: ReadonlyMap<string, number>;
  /** Support accounts: the support access grants running now (rule P-5: their actions carry the grant). */
  supportGrantIds?: string[];
  /** Support accounts: the running access per unit (R-16: an action carries the access of its hotel). */
  supportGrantByUnit?: ReadonlyMap<string, string>;
  /** E-17 (build step 3): the departments the person heads today, per hotel (unit department ids). */
  headedDepartments?: ReadonlyMap<string, string[]>;
}

export interface AuthContext {
  principal: Principal;
  grants: EffectiveGrants;
  now: Date;
  sessionId?: string;
  /**
   * Set while a Super Admin views as this context's principal: every write is refused. `admin` is
   * the viewing admin's own identity and rights, for the rules that must not follow the viewed
   * person (V-9: protected fields).
   */
  viewAs?: { adminUserId: string; viewAsSessionId: string; admin?: { principal: Principal; grants: EffectiveGrants } };
  supportAccessGrantId?: string;
  /** Departments the person heads, per unit. Filled from step 3; empty until then. */
  headedDepartments: Map<string, string[]>;
  /** Module stages of the request's units, loaded once per request by authorize. */
  stages?: Map<string, Map<string, { stage: 'TEST' | 'PILOT' | 'PRODUCTION' | 'OFF'; pilotRestricted: boolean; participant: boolean }>>;
}

/** What is being accessed. */
export interface Target {
  /**
   * The record's unit, or the active unit for create and list; null for a group-level function;
   * 'ANY' for records that belong to no unit (accounts, sessions): the key must count somewhere.
   */
  unitId: string | null | 'ANY';
  access: 'read' | 'write';
  /** Reading one specific record: a refusal must not confirm that it exists (404). */
  detail?: boolean;
  record?: RecordFacts;
  /** A read-only aggregate endpoint: the only place a SUMMARY grant passes. */
  projection?: 'summary';
  /** Hotel-only data (apartments, occupancy): refused in the Central unit. */
  hotelOnly?: boolean;
}

/** Facts about one record that the record rule needs; each module supplies its own. */
export interface RecordFacts {
  /** Employees for whom this is "their own" record (the module's owner predicate). */
  ownerEmployeeIds?: readonly string[];
  /** Accounts for whom this is their own record (sessions, devices, preferences). */
  ownerUserIds?: readonly string[];
  /** Whose data it is, for per-subject denies. */
  subjectEmployeeId?: string | null;
  /** Who asked, for keys that forbid deciding one's own request. */
  requestedByEmployeeId?: string | null;
  requestedByUserId?: string | null;
  departmentIds?: readonly string[];
}

export interface Authorization {
  scopes: RecordScope[];
  /** The module is switched off in this unit: the data is shown as history, read-only. */
  historical: boolean;
  actingFor?: string;
}
