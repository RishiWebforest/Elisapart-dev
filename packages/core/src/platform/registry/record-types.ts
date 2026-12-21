// Rule X-10 (RT-1, slice 2a): the one register of record types. Every table that points at "any
// record" (`entity_type`, `entity_id`) takes only the names listed here: the three writers refuse
// another name before the database does, and the database refuses it too (a check on each such
// column, written out from this list by `scripts/record-types-sql.ts`; rule RT-2).
//
// A new kind of record is added here, and a migration renews the checks: `tests/registry.test.ts`
// fails until both say the same. Later slices add to an entry what they need of a type: who may see
// a record (2c files, 2d comments), how long it is kept and how it is found (2f), whether a reminder
// about it still matters (2b).

export interface RecordTypeDef {
  /** The module the type belongs to (as in the rights catalogue and the audit entries). */
  module: string;
  /** Whether a record of the type belongs to one hotel, to the group, or can be either. */
  owner: 'unit' | 'group' | 'either';
}

export const RECORD_TYPES = {
  // Identity and rights
  User: { module: 'admin', owner: 'group' },
  Role: { module: 'admin', owner: 'group' },
  RoleAssignment: { module: 'admin', owner: 'either' },
  PermissionOverride: { module: 'admin', owner: 'either' },
  SupportAccessGrant: { module: 'admin', owner: 'either' },
  // Hotels and rollout
  Unit: { module: 'admin', owner: 'unit' },
  UnitModule: { module: 'admin', owner: 'unit' },
  GoLiveRecord: { module: 'admin', owner: 'unit' },
  ModuleParallelRun: { module: 'admin', owner: 'unit' },
  Setting: { module: 'admin', owner: 'either' },
  // Master data
  MasterValue: { module: 'admin', owner: 'either' },
  // Employees
  Department: { module: 'hr', owner: 'group' },
  UnitDepartment: { module: 'hr', owner: 'unit' },
  Employee: { module: 'hr', owner: 'group' },
  EmployeeUnit: { module: 'hr', owner: 'unit' },
  // Tasks
  Task: { module: 'tasks', owner: 'unit' },
  // Files (slice 2c): the document, for its history
  File: { module: 'platform', owner: 'unit' },
  // Comments (slice 2d): a comment on a record, for its history and its attachments
  Comment: { module: 'platform', owner: 'unit' },
  // Read and understood (slice 2d): a request to one person, for the history of the record it is about
  Acknowledgment: { module: 'platform', owner: 'unit' },
  // Exports (slice 2d): an export a person asked for, for its audit entry and its message
  ExportJob: { module: 'platform', owner: 'either' },
  // Templates (slice 2e): a task or checklist template, central or a hotel's own
  Template: { module: 'admin', owner: 'either' },
  // Recurring tasks and checklists (slice 2e): a series, and an item of a checklist (its photos)
  TaskSeries: { module: 'tasks', owner: 'unit' },
  ChecklistItem: { module: 'tasks', owner: 'unit' },
  // My Approvals (slice 2e): a request for a decision, for its history and its message
  ApprovalRequest: { module: 'platform', owner: 'either' },
  // Saved views (slice 2f): a named view of a list, personal or a published default
  SavedView: { module: 'platform', owner: 'either' },
  // Retention (slice 2f): a hold that keeps records from removal
  LegalHold: { module: 'admin', owner: 'either' },
  // Retention (slice 2f): a record whose retention period has ended (the message about it, its history)
  RetentionCandidate: { module: 'admin', owner: 'either' },
  // Privacy (slice 2g): a person's request for their data (its history and its messages)
  DataAccessRequest: { module: 'admin', owner: 'group' },
  // Imports (slice 2g): one import from a file, for its audit entry
  ImportJob: { module: 'admin', owner: 'either' },
  // Report a problem (slice 2g): a report to system administration, for its message and history
  ProblemReport: { module: 'platform', owner: 'either' },
  // System status (slice 2h): a group of identical errors, for its message and history
  ErrorGroup: { module: 'admin', owner: 'group' },
  // Processor register and interfaces (slice 2h): a service with its documents; an interface, for its messages
  Processor: { module: 'admin', owner: 'group' },
  InterfaceConnection: { module: 'admin', owner: 'either' },
  // Backups and restore tests (slice 2h): for their messages and the audit entry of a recorded test
  BackupRun: { module: 'admin', owner: 'group' },
  RestoreTest: { module: 'admin', owner: 'group' },
  // Build step 3, part 2: a document of a person's personnel file (one file each), for its files and history
  PersonnelDocument: { module: 'hr', owner: 'unit' },
  // Build step 3, part 3: a person's fixed substitute in a hotel, a representation, a return summary
  FixedSubstitute: { module: 'admin', owner: 'unit' },
  Representation: { module: 'admin', owner: 'unit' },
  ReturnSummary: { module: 'platform', owner: 'either' },
  // Build step 4: an apartment or general area of a hotel, and its internal notes
  Location: { module: 'admin', owner: 'unit' },
  LocationNote: { module: 'admin', owner: 'unit' },
  // Build step 5: one hotel's roster week (its draft, its publications, its mass changes), for its history
  RosterWeek: { module: 'roster', owner: 'unit' },
  // Step 5, part 2: a person's shift change and its confirmation (messages, reminders).
  ShiftChange: { module: 'roster', owner: 'unit' },
  // Build step 6, part 1: a hotel's reception phone, for its history (registered, renamed, replaced, revoked).
  KioskDevice: { module: 'time', owner: 'unit' },
  // Part 2: a worked session by its `record_key` (the message "closed by the portal"); its history joins with part 3.
  TimeRecord: { module: 'time', owner: 'unit' },
  // Part 2: a live status (out of house, a temporary status); the table itself is its history (set, ended, by whom).
  PresenceStatusEntry: { module: 'time', owner: 'unit' },
  // Part 2 (decision 7): a published shift by its `shift_key`, which stays the same across publications. The clock
  // reminders hang on it; it has no history of its own.
  Shift: { module: 'time', owner: 'unit' },
  // Part 3: a request to correct one entry of a time record (POT-COR-…), its files, history and messages.
  CorrectionRequest: { module: 'time', owner: 'unit' },
  // Part 4: a hotel's own holiday (OQ-48), for its history (added, renamed, moved, switched off or on).
  PublicHoliday: { module: 'time', owner: 'unit' },
} as const satisfies Record<string, RecordTypeDef>;

export type RecordType = keyof typeof RECORD_TYPES;

/** Every registered name, in the order of the list. */
export const RECORD_TYPE_NAMES = Object.keys(RECORD_TYPES) as RecordType[];

export const isRecordType = (name: unknown): name is RecordType => typeof name === 'string' && Object.hasOwn(RECORD_TYPES, name);

/**
 * RT-1: refuses a name that is not registered. This is a programming error, never an answer to a
 * person: the type of a record is written by code, not typed by anyone.
 */
export function assertRecordType(name: string): asserts name is RecordType {
  if (!isRecordType(name)) throw new Error(`record type "${name}" is not registered (platform/registry/record-types.ts)`);
}

/** The columns that hold a record type, with the name of their check and whether the column may be empty. */
export const RECORD_TYPE_COLUMNS = [
  { table: 'audit.entries', column: 'entity_type', constraint: 'entries_entity_type_registered', nullable: false },
  { table: 'audit.entries', column: 'root_entity_type', constraint: 'entries_root_entity_type_registered', nullable: false },
  { table: 'audit.sensitive_access', column: 'entity_type', constraint: 'sensitive_access_entity_type_registered', nullable: true },
  { table: 'process_numbers', column: 'entity_type', constraint: 'process_numbers_entity_type_registered', nullable: false },
  { table: 'notifications', column: 'entity_type', constraint: 'notifications_entity_type_registered', nullable: false },
  { table: 'reminders', column: 'entity_type', constraint: 'reminders_entity_type_registered', nullable: false },
  { table: 'file_links', column: 'entity_type', constraint: 'file_links_entity_type_registered', nullable: false },
  { table: 'upload_sessions', column: 'target_entity_type', constraint: 'upload_sessions_target_entity_type_registered', nullable: true },
  { table: 'comments', column: 'entity_type', constraint: 'comments_entity_type_registered', nullable: false },
  { table: 'acknowledgments', column: 'entity_type', constraint: 'acknowledgments_entity_type_registered', nullable: false },
  { table: 'approval_requests', column: 'entity_type', constraint: 'approval_requests_entity_type_registered', nullable: false },
  { table: 'search_documents', column: 'entity_type', constraint: 'search_documents_entity_type_registered', nullable: false },
  { table: 'retention_candidates', column: 'entity_type', constraint: 'retention_candidates_entity_type_registered', nullable: false },
  // Review 05, F-40: the four further columns that point at "any record".
  { table: 'representation_items', column: 'entity_type', constraint: 'representation_items_entity_type_registered', nullable: false },
  { table: 'representations', column: 'source_type', constraint: 'representations_source_type_registered', nullable: true },
  { table: 'tasks', column: 'source_entity_type', constraint: 'tasks_source_entity_type_registered', nullable: true },
  { table: 'import_rows', column: 'target_entity_type', constraint: 'import_rows_target_entity_type_registered', nullable: true },
] as const;

/** The check of one column, as the migration writes it. */
export function recordTypeCheck(column: string, nullable: boolean, names: readonly string[] = RECORD_TYPE_NAMES): string {
  const list = names.map((name) => `'${name}'`).join(', ');
  return nullable ? `${column} IS NULL OR ${column} IN (${list})` : `${column} IN (${list})`;
}

/**
 * The statements that put the checks in place (again): the body of a migration. Review 05, F-40: each check
 * is added "not valid" (a short lock, no read of the table) and then validated, which reads the table without
 * stopping writes; the large tables (the audit log) are no longer held for the time of a full check.
 */
export function recordTypeSql(names: readonly string[] = RECORD_TYPE_NAMES): string {
  return RECORD_TYPE_COLUMNS.flatMap(({ table, column, constraint, nullable }) => [
    `ALTER TABLE ${table} DROP CONSTRAINT IF EXISTS ${constraint};`,
    `ALTER TABLE ${table} ADD CONSTRAINT ${constraint} CHECK (${recordTypeCheck(column, nullable, names)}) NOT VALID;`,
    `ALTER TABLE ${table} VALIDATE CONSTRAINT ${constraint};`,
  ]).join('\n');
}
