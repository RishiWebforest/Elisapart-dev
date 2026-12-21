// Settings registered in build step 1 (docs/plans/foundation.md B7). Each module adds its own list
// here when it is built. Sessions and accounts belong to no hotel, so these are central values.
import { RETENTION_CATEGORIES } from '../files/catalogue';
import { z } from 'zod';
import { defineSetting, type SettingDefinition } from './definition';

const minutes = (max: number) => z.number().int().min(1).max(max);

export const AUTH_SETTINGS = {
  sessionLockAfterMinutes: defineSetting({
    key: 'auth.session.lockAfterMinutes',
    schema: minutes(240),
    default: 15,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'spec §3.1, p. 5',
  }),
  sessionAbsoluteLifetimeDays: defineSetting({
    key: 'auth.session.absoluteLifetimeDays',
    schema: z.number().int().min(1).max(365),
    default: 30,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'proposed (area 01)',
  }),
  loginMaxFailedAttempts: defineSetting({
    key: 'auth.login.maxFailedAttempts',
    schema: z.number().int().min(3).max(20),
    default: 5,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'proposed; COM-01 design text',
  }),
  loginTempLockMinutes: defineSetting({
    key: 'auth.login.tempLockMinutes',
    schema: minutes(1440),
    default: 15,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'proposed; COM-01 design text',
  }),
  unlockMaxFailedAttempts: defineSetting({
    key: 'auth.unlock.maxFailedAttempts',
    schema: z.number().int().min(1).max(10),
    default: 3,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'COM-03 design text; foundation plan decision 13',
  }),
  passwordMinLength: defineSetting({
    key: 'auth.password.minLength',
    schema: z.number().int().min(8).max(128),
    default: 12,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'proposed; matches the design',
  }),
  passwordResetValidityMinutes: defineSetting({
    key: 'auth.token.passwordResetValidityMinutes',
    schema: minutes(1440),
    default: 60,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'proposed; matches the design',
  }),
  invitationValidityDays: defineSetting({
    key: 'auth.token.invitationValidityDays',
    schema: z.number().int().min(1).max(60),
    default: 7,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'proposed',
  }),
  tokenResendCooldownSeconds: defineSetting({
    key: 'auth.token.resendCooldownSeconds',
    schema: z.number().int().min(10).max(3600),
    default: 60,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'COM-02 design text',
  }),
  stepUpValidMinutes: defineSetting({
    key: 'auth.stepUp.validMinutes',
    schema: minutes(60),
    default: 5,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'foundation plan decision 14',
  }),
  externalPasskeyRequired: defineSetting({
    key: 'auth.external.passkeyRequired',
    schema: z.boolean(),
    default: true,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'OQ-40',
  }),
} as const;

export const ADMIN_SETTINGS = {
  supportMaxDurationHours: defineSetting({
    key: 'support.maxDurationHours',
    schema: z.number().int().min(1).max(720),
    default: 72,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'proposed (area 01)',
  }),
  viewAsMaxDurationMinutes: defineSetting({
    key: 'viewAs.maxDurationMinutes',
    schema: minutes(480),
    default: 60,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'proposed (area 01)',
  }),
  dataExportFileValidityDays: defineSetting({
    key: 'privacy.dataExport.fileValidityDays',
    schema: z.number().int().min(1).max(90),
    default: 7,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'proposed; SA-24 design text',
  }),
  restoreTestIntervalDays: defineSetting({
    key: 'system.restoreTest.intervalDays',
    schema: z.number().int().min(7).max(365),
    default: 90,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'area 02',
  }),
} as const;

/** Settings of the rights editor (SA-05). */
export const RIGHTS_SETTINGS = {
  expiredVisibleDays: defineSetting({
    key: 'admin.rights.expiredVisibleDays',
    schema: z.number().int().min(0).max(365),
    default: 30,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'SA-05 "expired" frame: an ended additional right stays listed; foundation-1b.md row 25',
  }),
} as const;

/** Settings of the absence module that SA-03 already shows (stored now, read when the module is built). */
export const ABSENCE_SETTINGS = {
  colleagueDisplay: defineSetting({
    key: 'absence.colleagueDisplay',
    schema: z.enum(['SICK', 'ABSENT']),
    default: 'SICK' as 'SICK' | 'ABSENT',
    overridePolicy: 'UNIT_ANY',
    source: 'OQ-8 proposed default: the spec shows "sick"; a hotel may show "absent" to colleagues without a leadership role',
  }),
} as const;

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/** Notifications and reminders (slice 2b; SA-11; spec §3.3, PLAT-17, PLAT-18, PLAT-21). Berlin time. */
export const NOTIFICATION_SETTINGS = {
  quietStart: defineSetting({
    key: 'notifications.quietHours.start',
    schema: clock,
    default: '00:00',
    overridePolicy: 'CENTRAL_ONLY',
    source: 'spec §3.3 p. 6, PLAT-18',
  }),
  quietEnd: defineSetting({
    key: 'notifications.quietHours.end',
    schema: clock,
    default: '06:00',
    overridePolicy: 'CENTRAL_ONLY',
    source: 'spec §3.3 p. 6, PLAT-18',
  }),
  defaultPushMode: defineSetting({
    key: 'notifications.push.defaultMode',
    schema: z.enum(['IMMEDIATE', 'BUNDLED']),
    default: 'BUNDLED' as 'IMMEDIATE' | 'BUNDLED',
    overridePolicy: 'CENTRAL_ONLY',
    source: 'spec §3.3 p. 6: bundled for new accounts',
  }),
  bundleIntervalMinutes: defineSetting({
    key: 'notifications.push.bundleIntervalMinutes',
    schema: z.union([z.literal(30), z.literal(60), z.literal(90), z.literal(120), z.literal(180)]),
    default: 180 as 30 | 60 | 90 | 120 | 180,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'spec §3.3 p. 6 (every 3 hours); decision D-2 of slice 2b',
  }),
  bundleAnchor: defineSetting({
    key: 'notifications.push.bundleAnchor',
    schema: clock,
    default: '06:00',
    overridePolicy: 'CENTRAL_ONLY',
    source: 'data model proposal (slots 06, 09 … 21); decision D-2 of slice 2b',
  }),
  /**
   * PS-3 (review 04, F-04): the push services a device may register. An entry is a host name, or
   * "*.name" for every host below it. Browsers get their address from their maker's service: Chrome and
   * most Android browsers (FCM), Firefox (Mozilla), Edge (Windows), Safari (Apple).
   */
  pushAllowedHosts: defineSetting({
    key: 'notifications.push.allowedHosts',
    schema: z
      .array(z.string().regex(/^(\*\.)?([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/))
      .min(1)
      .max(50),
    default: ['fcm.googleapis.com', 'updates.push.services.mozilla.com', '*.notify.windows.com', '*.push.apple.com'],
    overridePolicy: 'CENTRAL_ONLY',
    source: 'fix plan for review 04 (PS-3)',
  }),
  /** PS-3: devices with push per account. */
  pushMaxDevicesPerAccount: defineSetting({
    key: 'notifications.push.maxDevicesPerAccount',
    schema: z.number().int().min(1).max(100),
    default: 10,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'fix plan for review 04 (PS-3)',
  }),
  /** PS-3: a push address that failed this often in a row is taken out. */
  pushRevokeAfterFailures: defineSetting({
    key: 'notifications.push.revokeAfterFailures',
    schema: z.number().int().min(1).max(100),
    default: 5,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'fix plan for review 04 (PS-3)',
  }),
  infoBoardKeepDays: defineSetting({
    key: 'notifications.infoBoard.keepDays',
    schema: z.number().int().min(7).max(730),
    default: 90,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'data model proposal',
  }),
  standardOffsetsDays: defineSetting({
    key: 'reminder.standard.offsetsDays',
    schema: z.array(z.number().int().min(0).max(365)).min(1).max(6),
    default: [7, 1, 0],
    overridePolicy: 'CENTRAL_ONLY',
    source: 'spec §3.3 "central configurable pre-due intervals"; data model proposal',
  }),
  standardAt: defineSetting({
    key: 'reminder.standard.at',
    schema: clock,
    default: '08:00',
    overridePolicy: 'CENTRAL_ONLY',
    source: 'slice 2c (VD-2): the hour of a reminder that is about a day (a validity date)',
  }),
  taskOverdueHours: defineSetting({
    key: 'reminder.task.overdueHours',
    schema: z.number().int().min(1).max(168),
    default: 24,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'spec §3.3 p. 6 and §12 p. 28 (+24 h)',
  }),
  taskAllDayAt: defineSetting({
    key: 'reminder.task.allDayAt',
    schema: clock,
    default: '08:00',
    overridePolicy: 'CENTRAL_ONLY',
    source: 'slice 2b plan (RM-2): when a task without a time is reminded on its day',
  }),
} as const;

/** Files (slice 2c; X-16, UP-1, PV-1, UP-2). Central only. */
export const FILE_SETTINGS = {
  maxBytes: defineSetting({
    key: 'files.upload.maxBytes',
    schema: z.number().int().min(1_048_576).max(104_857_600),
    default: 20_971_520,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'COM-18 frame (max. 20 MB); slice 2c decision D-2',
  }),
  allowedKinds: defineSetting({
    key: 'files.upload.allowedTypes',
    schema: z.array(z.enum(['pdf', 'jpeg', 'png', 'webp', 'docx', 'xlsx', 'csv'])).min(1),
    default: ['pdf', 'jpeg', 'png', 'webp', 'docx', 'xlsx', 'csv'] as Array<'pdf' | 'jpeg' | 'png' | 'webp' | 'docx' | 'xlsx' | 'csv'>,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'slice 2c decision D-2 (SVG only for logos, never here)',
  }),
  previewMaxPages: defineSetting({
    key: 'files.preview.maxPages',
    schema: z.number().int().min(1).max(50),
    default: 10,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'slice 2c plan (PV-1)',
  }),
  uploadMinutes: defineSetting({
    key: 'files.upload.sessionMinutes',
    schema: z.number().int().min(5).max(1440),
    default: 60,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'slice 2c plan (UP-2)',
  }),
  /** SC-2 (review 04, F-13): files that wait for the virus check longer than this are reported to system administration. */
  scanWaitingAlertHours: defineSetting({
    key: 'files.scan.waitingAlertHours',
    schema: z.number().int().min(1).max(168),
    default: 2,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'fix plan for review 04 (SC-2)',
  }),
} as const;

export const COMMENT_SETTINGS = {
  editWindowMinutes: defineSetting({
    key: 'comments.editWindowMinutes',
    schema: z.number().int().min(1).max(1440),
    default: 15,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'spec §3.5 p. 6, PLAT-29 ("15 min: configurable")',
  }),
  maxLength: defineSetting({
    key: 'comments.maxLength',
    schema: z.number().int().min(100).max(10_000),
    default: 2000,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'COM-15 frame (counter "/ 2000"); slice 2d plan (CM-2)',
  }),
} as const;

/**
 * Retention periods (slice 2f, RT-1, RT-2, decision D-9): one setting per category, in years, central,
 * effective from a date; never below the category's minimum (the schema refuses it, the service says so).
 */
export const RETENTION_SETTINGS: Readonly<Record<string, SettingDefinition<number>>> = Object.fromEntries(
  RETENTION_CATEGORIES.map((category) => [
    category.key,
    defineSetting({
      key: `retention.period.${category.key}`,
      schema: z.number().int().min(category.minimumYears).max(30),
      default: category.years,
      overridePolicy: 'CENTRAL_ONLY',
      source: 'OQ-25 (proposed default); slice 2f plan (D-9)',
      // Review 04, F-24: changed with `setRetentionPeriod` only.
      ownScreen: 'SA-15 Retention',
    }),
  ]),
);

/** Saved views (slice 2f; rule V-12 of the fix round for review 04). */
export const VIEW_SETTINGS = {
  /** How many views of their own a person keeps, over all lists. */
  maxPerPerson: defineSetting({
    key: 'views.maxPerPerson',
    schema: z.number().int().min(1).max(500),
    default: 50,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'fix plan for review 04 (V-12)',
  }),
} as const;

/** Search (slice 2f, SE-1). */
export const SEARCH_SETTINGS = {
  minQueryLength: defineSetting({
    key: 'search.minQueryLength',
    schema: z.number().int().min(1).max(10),
    default: 2,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'data model proposal; slice 2f plan (SE-1)',
  }),
} as const;

/** The archive (slice 2f, AR-1, decision D-5). */
export const ARCHIVE_SETTINGS = {
  taskHistoryDays: defineSetting({
    key: 'tasks.history.days',
    schema: z.number().int().min(1).max(365),
    default: 30,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'slice 2f plan (AR-1, decision D-5)',
  }),
} as const;

export const TASK_TEMPLATE_SETTINGS = {
  maxItems: defineSetting({
    key: 'tasks.checklist.maxItems',
    schema: z.number().int().min(1).max(500),
    default: 100,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'slice 2e plan (TP-6)',
  }),
  leadDays: defineSetting({
    key: 'tasks.recurrence.leadDays',
    schema: z.number().int().min(0).max(60),
    default: 7,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'slice 2e plan (RC-2, decision D-5)',
  }),
} as const;

export const EXPORT_SETTINGS = {
  keepDays: defineSetting({
    key: 'exports.resultKeepDays',
    schema: z.number().int().min(1).max(90),
    default: 7,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'data model 02 (proposal 7 days); slice 2d plan (EX-4)',
  }),
  maxRows: defineSetting({
    key: 'exports.maxRows',
    schema: z.number().int().min(1000).max(1_000_000),
    default: 100_000,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'slice 2d plan (EX-2)',
  }),
} as const;

/** Slice 2g (DP-1, DP-2): who to contact about privacy, and how long the answer to a request may take. */
export const PRIVACY_SETTINGS = {
  contactName: defineSetting({
    key: 'privacy.contact.name',
    schema: z.string().trim().max(120),
    default: '',
    overridePolicy: 'CENTRAL_ONLY',
    source: 'spec §5.6 (privacy contact on My Data & Privacy); slice 2g plan',
  }),
  contactEmail: defineSetting({
    key: 'privacy.contact.email',
    schema: z.union([z.literal(''), z.email().max(254)]),
    default: '',
    overridePolicy: 'CENTRAL_ONLY',
    source: 'spec §5.6; slice 2g plan',
  }),
  answerDays: defineSetting({
    key: 'privacy.dataAccess.answerDays',
    schema: z.number().int().min(1).max(90),
    default: 30,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'COM-21 design text ("within one month"); slice 2g plan, decision D-4',
  }),
} as const;

/** Slice 2g (IM-2, IM-7): how large an import file may be, and how long its rows are kept. */
export const IMPORT_SETTINGS = {
  keepDays: defineSetting({
    key: 'imports.keepDays',
    schema: z.number().int().min(7).max(365),
    default: 90,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'data model 02 (proposal 90 days); slice 2g plan',
  }),
  maxRows: defineSetting({
    key: 'imports.maxRows',
    schema: z.number().int().min(10).max(100_000),
    default: 5000,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'slice 2g plan (IM-2)',
  }),
  maxBytes: defineSetting({
    key: 'imports.maxBytes',
    schema: z.number().int().min(10_000).max(50_000_000),
    default: 5_000_000,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'slice 2g plan (IM-2)',
  }),
} as const;

/** Slice 2g (RP-3): the screenshot of "Report a problem", off unless ticked, and its size. */
export const PROBLEM_REPORT_SETTINGS = {
  screenshotDefault: defineSetting({
    key: 'problemReport.screenshotDefault',
    schema: z.boolean(),
    default: false,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'decision of 2 Nov 2026 (audit C06): off by default, previewed',
  }),
  maxScreenshotBytes: defineSetting({
    key: 'problemReport.maxScreenshotBytes',
    schema: z.number().int().min(100_000).max(10_000_000),
    default: 3_000_000,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'slice 2g plan (RP-3)',
  }),
  /** RP-7 (review 04, F-26): reports a person can send within 24 hours. */
  maxPerDay: defineSetting({
    key: 'problemReport.maxPerDay',
    schema: z.number().int().min(1).max(1000),
    default: 20,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'fix plan for review 04 (RP-7)',
  }),
} as const;

/** Slice 2h (ER-8, row 22): how long error occurrences and job run rows are kept. */
export const SYSTEM_SETTINGS = {
  errorsKeepDays: defineSetting({
    key: 'system.errors.keepDays',
    schema: z.number().int().min(7).max(730),
    default: 90,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'data model 02 (proposal 90 days); slice 2h plan',
  }),
  jobLogKeepDays: defineSetting({
    key: 'system.jobLog.keepDays',
    schema: z.number().int().min(1).max(365),
    default: 30,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'data model 02 (proposal 30 days); slice 2h plan',
  }),
  /** BK-3: a successful backup older than this is overdue (the database is backed up several times a day). */
  backupDatabaseMaxAgeHours: defineSetting({
    key: 'system.backup.database.maxAgeHours',
    schema: z.number().int().min(1).max(168),
    default: 8,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'slice 2h plan (BK-3); PLAT-57 "several times a day"',
  }),
  /** BK-3: documents are backed up daily; two hours of slack. */
  backupFilesMaxAgeHours: defineSetting({
    key: 'system.backup.files.maxAgeHours',
    schema: z.number().int().min(1).max(336),
    default: 26,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'slice 2h plan (BK-3)',
  }),
  /** BK-5: the first reminder of a restore test, this many days before it is due. */
  restoreTestRemindDaysBefore: defineSetting({
    key: 'system.restoreTest.remindDaysBefore',
    schema: z.number().int().min(0).max(60),
    default: 14,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'slice 2h plan (BK-5)',
  }),
} as const;

/** Slice 2h (IF-2, IF-4): how often an interface is checked, and after how many failed checks an outage is told. */
export const INTERFACE_SETTINGS = {
  checkIntervalMinutes: defineSetting({
    key: 'interfaces.check.intervalMinutes',
    schema: z.number().int().min(1).max(1440),
    default: 5,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'slice 2h plan (IF-2)',
  }),
  notifyAfterConsecutive: defineSetting({
    key: 'interfaces.failure.notifyAfterConsecutive',
    schema: z.number().int().min(1).max(20),
    default: 2,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'data model 02 (proposal 1); slice 2h plan: 2, so one blip tells nobody',
  }),
} as const;

/** Build step 3, part 3: offboarding (OF-2, OF-3), sensitive grants (RE-5) and the return summary (RS-2). */
export const HR_SETTINGS = {
  deactivationDelayDays: defineSetting({
    key: 'hr.offboarding.deactivationDelayDays',
    schema: z.number().int().min(0).max(90),
    default: 14,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'step 3 plan (OF-3): the account is deactivated this many days after the exit date',
  }),
  alertDaysBefore: defineSetting({
    key: 'hr.offboarding.alertDaysBefore',
    schema: z.array(z.number().int().min(0).max(120)).min(1).max(4),
    default: [28, 7],
    overridePolicy: 'CENTRAL_ONLY',
    source: 'step 3 plan (OF-2), the lead times of TIME-51',
  }),
  sensitiveGrantRemindHoursBefore: defineSetting({
    key: 'rights.sensitiveGrant.remindHoursBefore',
    schema: z.number().int().min(1).max(168),
    default: 24,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'step 3 plan (RE-5, AUTH-18)',
  }),
  representationMaxDays: defineSetting({
    key: 'representation.maxDays',
    schema: z.number().int().min(1).max(365),
    default: 60,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'review 05 fixes, decision 14: a representation has an end, at most this many days after its start',
  }),
  returnSummaryRemindAfterHours: defineSetting({
    key: 'returnSummary.remindAfterHours',
    schema: z.number().int().min(1).max(168),
    default: 24,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'step 3 plan (RS-2, AUTH-21)',
  }),
} as const;

/**
 * Build step 5, part 2 (R-10, R-11; OQ-22, OQ-47, decision 3): the confirmation deadline of shift changes. Central
 * defaults; a hotel sets its own on ADM-18 (step 6). The publish dialog may choose hours for one publication.
 */
export const ROSTER_SETTINGS = {
  deadlineMode: defineSetting({
    key: 'roster.ack.deadlineMode',
    schema: z.enum(['BEFORE_SHIFT_START', 'HOURS_BEFORE_SHIFT']),
    default: 'BEFORE_SHIFT_START' as 'BEFORE_SHIFT_START' | 'HOURS_BEFORE_SHIFT',
    // Step 6 part 4, decision 9 (OQ-47): a hotel may only ask for earlier confirmation. A number of hours before the
    // shift is stricter than "before the shift starts".
    overridePolicy: 'UNIT_STRICTER_ONLY',
    isStricter: (unit, central) => unit === central || unit === 'HOURS_BEFORE_SHIFT',
    source: 'OQ-22 proposed default: the change is confirmed before the shift starts',
  }),
  deadlineHours: defineSetting({
    key: 'roster.ack.deadlineHours',
    schema: z.number().int().min(1).max(336),
    default: 24,
    // Decision 9: more hours before the shift are stricter.
    overridePolicy: 'UNIT_STRICTER_ONLY',
    isStricter: (unit, central) => unit >= central,
    source: 'OQ-47: Potsdam confirms 24 hours before the shift (used with HOURS_BEFORE_SHIFT)',
  }),
  reminderMinWindowHours: defineSetting({
    key: 'roster.ack.reminderMinWindowHours',
    schema: z.number().int().min(1).max(48),
    default: 2,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'spec TIME-07: a window of at least 2 hours gets one reminder halfway',
  }),
} as const;

/**
 * Build step 6, part 1 (docs/plans/time-clock.md, T-3, T-5, T-9, T-10): the reception phone and clocking. The PIN's
 * length and the lateness tolerance are central (the same for every hotel); the failures before the pad pauses, the
 * pause and the window in which a clock-in still belongs to a shift may be set per hotel. The "Zeit" card of SA-20
 * shows them (part 4, decision 9).
 */
export const TIME_CLOCK_SETTINGS = {
  pinLength: defineSetting({
    key: 'auth.kiosk.pinLength',
    schema: z.number().int().min(4).max(8),
    default: 4,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'spec TIME-14: a personal 4-digit PIN',
  }),
  maxPinFailures: defineSetting({
    key: 'auth.kiosk.maxPinFailures',
    schema: z.number().int().min(3).max(10),
    default: 5,
    // Review 11's round, decision D-8: a hotel may only allow fewer tries.
    overridePolicy: 'UNIT_STRICTER_ONLY',
    isStricter: (unit, central) => unit <= central,
    source: 'time-clock plan T-5: five wrong PINs pause the pad; at most 10 (review 10 F-01, decision 2)',
  }),
  pinPauseSeconds: defineSetting({
    key: 'auth.kiosk.pinPauseSeconds',
    schema: z.number().int().min(60).max(3600),
    default: 60,
    // D-8: a hotel may only pause longer.
    overridePolicy: 'UNIT_STRICTER_ONLY',
    isStricter: (unit, central) => unit >= central,
    source: 'time-clock plan T-5: the pad pauses for a minute; at least that (review 10 F-01, decision 2)',
  }),
  pinFailWindowMinutes: defineSetting({
    key: 'auth.kiosk.pinFailWindowMinutes',
    schema: z.number().int().min(1).max(60),
    default: 10,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'review 10 F-01, decision 2: wrong PINs are counted within this window from the first; a right PIN does not reset it',
  }),
  toleranceMinutes: defineSetting({
    key: 'time.lateness.toleranceMinutes',
    schema: z.number().int().min(0).max(60),
    default: 10,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'spec TIME-24: lateness counts from minute 11',
  }),
  matchWindowMinutes: defineSetting({
    key: 'time.clock.matchWindowMinutes',
    schema: z.number().int().min(15).max(720),
    default: 180,
    overridePolicy: 'UNIT_ANY',
    source: 'time-clock plan decision 5: a clock-in up to 3 hours before a shift belongs to it',
  }),
  // Part 2 (T-16, T-17): the clock reminders and the portal's closing of a forgotten session, the same for every hotel.
  missingStartMinutes: defineSetting({
    key: 'time.reminders.missingStartMinutes',
    schema: z.number().int().min(1).max(240),
    default: 10,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'spec TIME-25: a reminder 10 minutes after the planned start without clock-in',
  }),
  missingEndMinutes: defineSetting({
    key: 'time.reminders.missingEndMinutes',
    schema: z.number().int().min(1).max(240),
    default: 30,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'spec TIME-25: a reminder 30 minutes after the planned end without clock-out',
  }),
  maxOpenHours: defineSetting({
    key: 'time.session.maxOpenHours',
    schema: z.number().int().min(4).max(24),
    default: 16,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'time-clock plan decision 6: a session open over 16 hours is closed by the portal',
  }),
  closeGraceMinutes: defineSetting({
    key: 'time.session.closeGraceMinutes',
    schema: z.number().int().min(15).max(720),
    default: 120,
    overridePolicy: 'CENTRAL_ONLY',
    source:
      'review 10 F-10, decision D-2: a session with a shift is closed at its planned end once the missing-end reminder plus this grace has passed; a later clock-out by hand is marked',
  }),
  maxThreshold: defineSetting({
    key: 'time.corrections.maxThreshold',
    schema: z.number().int().min(1).max(20),
    default: 3,
    overridePolicy: 'CENTRAL_ONLY',
    source:
      'OQ-42, step 6 part 3 (T-22): from this employee-caused correction in a calendar month on, the screens say "−1 MAX-Punkt"; read at the decision and kept on the fact',
  }),
  // Part 4 (T-25, T-26): the reception phone's offline buffer, the same for every hotel.
  offlineMaxAgeHours: defineSetting({
    key: 'time.offline.maxAgeHours',
    schema: z.number().int().min(1).max(48),
    default: 12,
    overridePolicy: 'CENTRAL_ONLY',
    source:
      'decision of 17 Nov 2026 (part 4 plan): an offline list older than this takes no more PINs, and a press older than this when it arrives is a conflict',
  }),
  offlineMaxSkewMinutes: defineSetting({
    key: 'time.offline.maxSkewMinutes',
    schema: z.number().int().min(1).max(60),
    default: 5,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'part 4 plan T-26: a batch whose phone clock is off by more than this is a conflict',
  }),
} as const;

/** Every registered setting by key, for `PUT /admin/settings/:key` and the settings screens. */
export const SETTINGS_BY_KEY: ReadonlyMap<string, SettingDefinition<unknown>> = new Map(
  [
    ...Object.values(AUTH_SETTINGS),
    ...Object.values(ADMIN_SETTINGS),
    ...Object.values(HR_SETTINGS),
    ...Object.values(ROSTER_SETTINGS),
    ...Object.values(TIME_CLOCK_SETTINGS),
    ...Object.values(RIGHTS_SETTINGS),
    ...Object.values(ABSENCE_SETTINGS),
    ...Object.values(NOTIFICATION_SETTINGS),
    ...Object.values(FILE_SETTINGS),
    ...Object.values(COMMENT_SETTINGS),
    ...Object.values(EXPORT_SETTINGS),
    ...Object.values(TASK_TEMPLATE_SETTINGS),
    ...Object.values(SEARCH_SETTINGS),
    ...Object.values(VIEW_SETTINGS),
    ...Object.values(ARCHIVE_SETTINGS),
    ...Object.values(RETENTION_SETTINGS),
    ...Object.values(PRIVACY_SETTINGS),
    ...Object.values(IMPORT_SETTINGS),
    ...Object.values(PROBLEM_REPORT_SETTINGS),
    ...Object.values(SYSTEM_SETTINGS),
    ...Object.values(INTERFACE_SETTINGS),
  ].map((definition) => [definition.key, definition as SettingDefinition<unknown>]),
);
