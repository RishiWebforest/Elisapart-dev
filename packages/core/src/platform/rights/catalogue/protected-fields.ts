// Protected fields, transcribed from docs/plans/architecture-permissions.md §c in the document's row
// order. Change the document first, then this file.
//
// The document's cells say more than one row of ProtectedFieldDef can hold. Where that happens the
// part that didn't fit is kept as a comment on the row, so the serialiser's author can see the full rule:
//   - "Revealed by" / "Edited by" naming several permissions or a condition: the first key is stored.
//   - A field spread over several models: `entityName` is the main model, the others are named.
//   - `fieldPaths: ['*']`: the whole row is protected (the data model says "the whole row"), usually
//     only for rows matching a condition given in the comment.
// Entity and column names follow docs/plans/architecture-data-model/; most models arrive with their module.
import type { ProtectedFieldDef } from './types';

export const PROTECTED_FIELDS: readonly ProtectedFieldDef[] = [
  // Self: "yes (OQ-35, tap to show, logged)". Mask: replacement text (§3.2 example) on forms; hidden column in lists.
  {
    key: 'hr.employee.salary',
    entityName: 'EmployeeSalary',
    fieldPaths: ['monthlyGrossCents'],
    category: 'SALARY',
    reveal: { kind: 'PERMISSIONS', allOf: ['hr.salary_view'] },
    editPermissionKey: 'hr.salary_edit',
    selfVisible: true,
    maskStyle: 'REPLACEMENT_TEXT',
    logAccess: true,
    meaning: 'HR · salary amount and salary history rows (effective-dated)',
  },
  // Not one model: any value a salary can be read back from. ActualPosting amounts with employeeId set are
  // the stored case; AllocationRule/AllocationRun per-employee inputs, reports and group staffing cost follow
  // the same rule. Mask: hidden column; totals across ≥ 2 people stay visible.
  {
    key: 'hr.employee.salaryDerived',
    entityName: 'ActualPosting',
    fieldPaths: ['amountNetCents', 'amountGrossCents'],
    category: 'SALARY',
    reveal: { kind: 'PERMISSIONS', allOf: ['hr.salary_view'] },
    editPermissionKey: null,
    selfVisible: true,
    maskStyle: 'HIDE_COLUMN',
    logAccess: true,
    meaning: 'Any salary-derived value: personnel cost per person in allocation (FIN-31), reports, group staffing cost',
  },
  // Edited by: hr.bank_edit; the employee edits their own through hr.profile_edit_own.
  // Mask: after a change, the payroll export flag "Bank details changed" (OQ-5) is visible with the export.
  {
    key: 'hr.employee.bank',
    entityName: 'EmployeeBankAccount',
    fieldPaths: ['iban', 'bic', 'accountHolder'],
    category: 'BANK',
    reveal: { kind: 'PERMISSIONS', allOf: ['hr.bank_view'] },
    editPermissionKey: 'hr.bank_edit',
    selfVisible: true,
    maskStyle: 'REPLACEMENT_TEXT',
    logAccess: true,
    meaning: 'HR · IBAN, BIC, account holder',
  },
  // The document says "amounts"; the data model has the two yes/no columns on EmployeeTerms.
  {
    key: 'hr.employee.jobTicketJobBike',
    entityName: 'EmployeeTerms',
    fieldPaths: ['jobTicket', 'jobBike'],
    category: 'PAYROLL',
    reveal: { kind: 'PERMISSIONS', allOf: ['hr.salary_view'] },
    editPermissionKey: 'hr.salary_edit',
    selfVisible: true,
    maskStyle: 'REPLACEMENT_TEXT',
    logAccess: true,
    meaning: 'HR · job ticket / job bike amounts',
  },
  // Rows with visibility = INTERNAL_ONLY. Edited by: "same + hr.personnel_file_manage" (both needed).
  // Mask: document not listed; the count "n internal documents" is shown only to hr.personnel_file_manage.
  {
    key: 'hr.file.internal',
    entityName: 'PersonnelDocument',
    fieldPaths: ['*'],
    category: 'PERSONNEL_INTERNAL',
    reveal: { kind: 'PERMISSIONS', allOf: ['hr.personnel_file_internal_view'] },
    editPermissionKey: 'hr.personnel_file_internal_view',
    selfVisible: false,
    maskStyle: 'HIDE_COLUMN',
    logAccess: false,
    meaning: 'HR · personnel documents with visibility INTERNAL/employer-only, CVs, historical',
  },
  // Rows with sensitivity = DISCIPLINARY. Self: "yes, if marked employee-visible". Mask: not listed.
  {
    key: 'hr.file.disciplinary',
    entityName: 'PersonnelDocument',
    fieldPaths: ['*'],
    category: 'DISCIPLINARY',
    reveal: { kind: 'PERMISSIONS', allOf: ['hr.disciplinary_view'] },
    editPermissionKey: 'hr.disciplinary_manage',
    selfVisible: true,
    maskStyle: 'HIDE_COLUMN',
    logAccess: true,
    meaning: 'HR · documents of category warning/disciplinary',
  },
  // Revealed by: conversations.confidential_view or the note's audience (RecordAccessGrant); salary content
  // also needs hr.salary_view. Edited by: the author (no permission key). Mask: section hidden.
  {
    key: 'conversations.note.confidential',
    entityName: 'ConversationConfidentialNote',
    fieldPaths: ['body'],
    category: 'LEADERSHIP_NOTE',
    reveal: { kind: 'PERMISSIONS', allOf: ['conversations.confidential_view'] },
    editPermissionKey: null,
    selfVisible: false,
    maskStyle: 'HIDE_COLUMN',
    logAccess: false,
    meaning: 'Conversations · confidential leadership note',
  },
  // Edited by: "same". Mask: section hidden. logAccess is true although the category is not in the logged
  // set: the reveal permission is not sensitive, and its meaning in §a says "access logged".
  {
    key: 'complaints.leadershipNote',
    entityName: 'ComplaintLeadershipNote',
    fieldPaths: ['body'],
    category: 'LEADERSHIP_NOTE',
    reveal: { kind: 'PERMISSIONS', allOf: ['complaints.leadership_note_view'] },
    editPermissionKey: 'complaints.leadership_note_view',
    selfVisible: false,
    maskStyle: 'HIDE_COLUMN',
    logAccess: true,
    meaning: 'Complaints · leadership note',
  },
  // Revealed by: complaints.manage; the attributed person (self). Self: "yes (attributed person)".
  // The outcome is Complaint.outcomeText and the ComplaintRemedy rows. Mask: hidden from the recorder (OQ-98).
  {
    key: 'complaints.attribution',
    entityName: 'ComplaintAttribution',
    fieldPaths: ['departmentId', 'employeeId'],
    category: 'LEADERSHIP_NOTE',
    reveal: { kind: 'PERMISSIONS', allOf: ['complaints.manage'] },
    editPermissionKey: 'complaints.manage',
    selfVisible: true,
    maskStyle: 'HIDE_COLUMN',
    logAccess: false,
    meaning: 'Complaints · attributed department/person, outcome',
  },
  // Revealed by: payroll.month_view + hr.salary_view (both needed; only the first fits here).
  // Self: "own payroll documents only", so the employee never sees the line itself. Carryover amounts are
  // the same columns on lines with lineKind = CARRYOVER; PayrollExportLine holds the frozen copies.
  // Mask: hidden column (OQ-63).
  {
    key: 'payroll.line.amounts',
    entityName: 'PayrollLine',
    fieldPaths: ['grossSalaryCents', 'grossSalaryOverrideCents', 'bonusCents', 'bonusOverrideCents', 'overtimeHours', 'otherText'],
    category: 'PAYROLL',
    reveal: { kind: 'PERMISSIONS', allOf: ['payroll.month_view', 'hr.salary_view'] },
    editPermissionKey: 'payroll.month_prepare',
    selfVisible: false,
    maskStyle: 'HIDE_COLUMN',
    logAccess: true,
    meaning: 'Payroll · export lines: gross salary, bonus, overtime payout, other, carryover amounts',
  },
  // Revealed by: payroll.export_download / payroll.archive_view (either). Mask: download refused.
  {
    key: 'payroll.export.file',
    entityName: 'PayrollExportVersion',
    fieldPaths: ['fileId'],
    category: 'PAYROLL',
    reveal: { kind: 'PERMISSIONS', allOf: ['payroll.export_download'] },
    editPermissionKey: null,
    selfVisible: false,
    maskStyle: 'HIDE_COLUMN',
    logAccess: true,
    meaning: 'Payroll · export files (all versions)',
  },
  // Revealed by: payroll.documents_release (review). Self: "yes (after release)". Mask: not listed.
  {
    key: 'payroll.document.others',
    entityName: 'PayrollDocument',
    fieldPaths: ['*'],
    category: 'PAYROLL',
    reveal: { kind: 'PERMISSIONS', allOf: ['payroll.documents_release'] },
    editPermissionKey: null,
    selfVisible: true,
    maskStyle: 'HIDE_COLUMN',
    logAccess: true,
    meaning: 'Payroll · salary slips, certificates of other people',
  },
  // Revealed by: "max.view ✓", i.e. max.view held with record scope ALL (not own, not read).
  // Edited by: max.events_manage (inputs only). Mask: hidden column; OWN sees aggregates only.
  {
    key: 'max.result.amounts',
    entityName: 'MaxResultLine',
    fieldPaths: [
      'grossShareCents',
      'reserveHeldCents',
      'reserveReleasedCents',
      'reserveForfeitedCents',
      'moneyAdjustmentCents',
      'yearEndDistributionCents',
      'payoutCents',
      'reserveBalanceAfterCents',
    ],
    category: 'BONUS',
    reveal: { kind: 'PERMISSIONS', allOf: ['max.view'], recordScope: 'ALL' },
    editPermissionKey: 'max.events_manage',
    selfVisible: true,
    maskStyle: 'HIDE_COLUMN',
    logAccess: true,
    meaning: 'MAX · per-person premium, reserve held/released, payout',
  },
  // Revealed by: "max.view ✓", i.e. max.view held with record scope ALL. Self: "no (OQ-44)".
  {
    key: 'max.result.poolSharePct',
    entityName: 'MaxResultLine',
    fieldPaths: ['shareRatio'],
    category: 'BONUS',
    reveal: { kind: 'PERMISSIONS', allOf: ['max.view'], recordScope: 'ALL' },
    editPermissionKey: null,
    selfVisible: false,
    maskStyle: 'HIDE_COLUMN',
    logAccess: true,
    meaning: "MAX · a person's share of the pool",
  },
  // The history is the IllnessUpdate rows. Mask: others see "Sick" or "Absent" (hotel setting, OQ-8),
  // never details; that label is a derived status, not a FieldMaskRule text, hence HIDE_COLUMN.
  {
    key: 'absence.illness.details',
    entityName: 'IllnessReport',
    fieldPaths: ['requestedStartDate', 'startDate', 'expectedEndDate', 'actualEndDate', 'note', 'reportedLate'],
    category: 'HEALTH',
    reveal: { kind: 'PERMISSIONS', allOf: ['absence.illness_confirm'] },
    editPermissionKey: 'absence.illness_confirm',
    selfVisible: true,
    maskStyle: 'HIDE_COLUMN',
    logAccess: true,
    meaning: 'Absence · illness duration, note, history, "reported late" of others',
  },
  // Edited by: "same". Self: "balance + short explanation only (TIME-47)", so the employee doesn't see the
  // history itself. The limits are the DayAccountLimit rows.
  {
    key: 'absence.dayAccount.history',
    entityName: 'DayAccountEntry',
    fieldPaths: ['*'],
    category: 'PERSONNEL_INTERNAL',
    reveal: { kind: 'PERMISSIONS', allOf: ['absence.day_account_manage'] },
    editPermissionKey: 'absence.day_account_manage',
    selfVisible: false,
    maskStyle: 'HIDE_COLUMN',
    logAccess: false,
    meaning: 'Absence · day-account history and limits of others',
  },
  // Revealed by: time.live_status_details_view, or everyone if the employee chose "visible to all" (TIME-19;
  // visibility = ALL_EMPLOYEES). Edited by: self (no permission key). Mask: shows "Out of house" only.
  {
    key: 'time.status.outOfHouseNote',
    entityName: 'PresenceStatusEntry',
    fieldPaths: ['note', 'expectedReturnAt'],
    category: 'PERSONNEL_INTERNAL',
    reveal: { kind: 'PERMISSIONS', allOf: ['time.live_status_details_view'] },
    editPermissionKey: null,
    selfVisible: true,
    maskStyle: 'HIDE_COLUMN',
    logAccess: false,
    meaning: 'Time · out-of-house note, return time',
  },
  // Revealed by the reveal rule of the field that was changed; without it the audit shows "changed"
  // without values (OQ-79). The category is that field's category.
  {
    key: 'audit.values.protected',
    entityName: 'AuditEntry',
    fieldPaths: ['oldValues', 'newValues'],
    category: null,
    reveal: { kind: 'AS_AUDITED_FIELD' },
    editPermissionKey: null,
    selfVisible: false,
    maskStyle: 'CHANGED_ONLY',
    logAccess: false,
    meaning: 'Audit · old/new values of any protected field',
  },
  // Also covers Session.ip and Device.lastIp; SecurityEvent is the model that has both columns.
  {
    key: 'identity.security.ip',
    entityName: 'SecurityEvent',
    fieldPaths: ['ip', 'userAgent'],
    category: 'SECURITY',
    reveal: { kind: 'PERMISSIONS', allOf: ['admin.sessions_manage'] },
    editPermissionKey: null,
    selfVisible: true,
    maskStyle: 'HIDE_COLUMN',
    logAccess: false,
    meaning: 'Identity · IP addresses, user agents of sessions, devices, security events',
  },
  // Also covers Session.tokenHash, Device.deviceKeyHash, KioskDevice.tokenHash, KioskPin.pinDigest and
  // AccountToken.tokenHash. Mask: never serialised; the PIN is shown once at assignment.
  {
    key: 'identity.secrets',
    entityName: 'PasswordCredential',
    fieldPaths: ['hash'],
    category: 'SECURITY',
    reveal: { kind: 'NOBODY' },
    editPermissionKey: null,
    selfVisible: false,
    maskStyle: 'HIDE_COLUMN',
    logAccess: false,
    meaning:
      'Identity · password hash, passkey private material (never stored), session/device/kiosk token hashes, kiosk PIN digest, account tokens',
  },
  // Edited by: media.share (set only). Mask: never shown.
  {
    key: 'media.shareLink.password',
    entityName: 'MediaShareLink',
    fieldPaths: ['passwordHash'],
    category: 'SECURITY',
    reveal: { kind: 'NOBODY' },
    editPermissionKey: 'media.share',
    selfVisible: false,
    maskStyle: 'HIDE_COLUMN',
    logAccess: false,
    meaning: 'Media · share-link password (hash)',
  },
];
