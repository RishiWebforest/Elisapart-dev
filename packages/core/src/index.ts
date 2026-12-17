// Public surface of @elisapart/core. apps/* import from here (and '@elisapart/core/jobs'), never
// from Prisma or src/generated directly.
export { withScope, systemScope } from './db/scope';
export type { Scope, ScopeOptions, Tx } from './db/scope';
export { disconnectDb } from './db/client';
export { AppError, isAppError } from './platform/errors';
export type { ErrorDetail } from './platform/errors';
export { newId, isUuidV7 } from './platform/ids';
export {
  assertRecordType,
  isRecordType,
  RECORD_TYPE_NAMES,
  RECORD_TYPES,
  type RecordType,
  type RecordTypeDef,
} from './platform/registry/record-types';
export { MASTER_LISTS, masterList, type MasterListDef } from './platform/masterdata/lists';
export {
  EVENT_TYPES,
  NOTIFICATION_GROUPS,
  renderNotification,
  type EventTypeDef,
  type NotificationGroup,
} from './platform/notifications/events';
export { notify, type FanoutJob, type NotifyInput, type Recipients } from './platform/notifications/notify';
export { runFanout, type FanoutResult } from './platform/notifications/fanout.service';
export {
  changeNotificationSettings,
  markPushReceived,
  notificationSettings,
  revokePushSubscription,
  savePushSubscription,
  type NotificationSettingsChange,
  type NotificationSettingsView,
} from './platform/notifications/preferences.service';
export {
  runNotificationTick,
  sendDueEmails,
  sendDueFor,
  sendDuePushes,
  type SendResult as PushSendResult,
  type TickResult,
} from './platform/notifications/send.service';
export { fireDueReminders } from './platform/notifications/reminders.service';
export {
  changeNotificationRules,
  notificationRules,
  sendTestPush,
  type NotificationRulesChange,
  type NotificationRulesView,
  type RuleValues,
} from './platform/notifications/rules.service';
export {
  infoBoard,
  markAllNotificationsRead,
  markNotificationRead,
  type InfoBoard,
  type InfoBoardItem,
} from './platform/notifications/infoboard.service';
export {
  createMasterValue,
  deactivateMasterValue,
  getMasterValue,
  listMasterLists,
  listMasterValues,
  MASTER_VALUE_SORTS,
  MASTER_VALUE_STATUSES,
  pickMasterValues,
  reactivateMasterValue,
  reviewMasterValue,
  updateMasterValue,
  type CreateMasterValueInput,
  type MasterListRow,
  type MasterListsView,
  type MasterReviewOutcome,
  type MasterReviewStatus,
  type MasterValueDetail,
  type MasterValueList,
  type MasterValueQuery,
  type MasterValueRow,
  type MasterValueStatus,
  type PickedValue,
  type ReviewMasterValueInput,
  type UpdateMasterValueInput,
} from './platform/masterdata/masterdata.service';
export { isUuid, likeText, pageRequest, pageWithin, sortOf, sortText, type PickPage, type PickQuery, type Sort } from './platform/lists';
export { logger } from './platform/logger';
export { runWithContext, currentContext, extendContext } from './platform/context';
export type { RequestContext } from './platform/context';
export { checkDatabase, checkReadiness } from './platform/health';
export type { Readiness } from './platform/health';
export { recordJobRun } from './platform/job-runs';
export type { JobRun, JobRunStatus } from './platform/job-runs';
export { SYSTEM_ACTOR, SYSTEM_USER_ID } from './platform/actor';
export type { Actor, ActorType } from './platform/actor';
export { writeAudit, diffChanges, recordSensitiveAccess } from './platform/audit/audit.service';
export { ensureAuditPartitions } from './platform/audit/partitions';
export { recordHistoryPage, HISTORY_PAGE, type HistoryPage, type HistoryEntry } from './platform/audit/history';
export type { EntryView, EntryChange, ActorKind } from './platform/audit/entries';
export {
  searchAudit,
  auditEntry,
  auditActors,
  auditReach,
  searchAccessLog,
  AUDIT_ACTIONS,
  AUDIT_MODULES,
  ACCESS_KINDS,
  AUDIT_MAX_DAYS,
  type AuditFilters,
  type AuditPage,
  type AuditRow,
  type AuditEntryDetail,
  type AuditActor,
  type AccessFilters,
  type AccessPage,
  type AccessRow,
  type AuditReach,
} from './platform/audit/search';
export { recordAccess, HAS_PANELS, type RecordAccess } from './platform/registry/access';
export {
  recordComments,
  writeComment,
  editComment,
  withdrawComment,
  mentionable,
  COMMENT_CATEGORIES,
  COMMENT_TYPES,
  type CommentView,
  type CommentsPage,
  type CommentCategory,
  type Mentionable,
  type WriteCommentInput,
} from './platform/comments/comments.service';
export {
  askToConfirm,
  askable,
  fileAcknowledgments,
  myOpenActions,
  acknowledgmentFor,
  confirmAcknowledgment,
  cancelAcknowledgment,
  MAX_ASKED,
  type AcknowledgmentView,
  type FileAcknowledgments,
  type OpenAction,
  type AskInput,
} from './platform/acknowledgments/acknowledgments.service';
export {
  requestExport,
  exportJob,
  latestExport,
  cancelExport,
  exportContent,
  runExport,
  expireExports,
  EXPORT_KINDS,
  EXPORT_FORMATS,
  type ExportView,
  type ExportRequest,
  type ExportKind,
  type ExportFormat,
} from './platform/exports/exports.service';
export {
  listTemplates,
  getTemplate,
  createTemplate,
  updateTemplate,
  copyTemplate,
  setTemplateActive,
  usableTemplates,
  TEMPLATE_KINDS,
  ITEM_KINDS,
  type TemplateKind,
  type TemplateUse,
  type ItemKind,
  type TemplateContent,
  type ChecklistItemDef,
  type TemplateRow,
  type TemplateList,
  type TemplateDetail,
  type TemplateQuery,
  type CreateTemplateInput,
  type UpdateTemplateInput,
  type UsableTemplate,
} from './platform/templates/templates.service';
export {
  listApprovals,
  getApproval,
  mayDecide,
  type ApprovalRow,
  type ApprovalList,
  type ApprovalDetail,
  type ApprovalStatus,
} from './platform/approvals/approvals.service';
export { APPROVAL_SOURCES, APPROVAL_SOURCE_KEYS, type ApprovalSourceKey } from './platform/approvals/sources';
export type { AuditInput, AuditChange, AuditAction, SensitiveAccessInput } from './platform/audit/audit.service';
export { getSetting, setSetting, settingByKey } from './platform/settings/settings.service';
export { changeSetting, type SettingChange } from './platform/settings/settings.admin';
export {
  AUTH_SETTINGS,
  ADMIN_SETTINGS,
  ABSENCE_SETTINGS,
  FILE_SETTINGS,
  NOTIFICATION_SETTINGS,
  RIGHTS_SETTINGS,
  PRIVACY_SETTINGS,
  IMPORT_SETTINGS,
  PROBLEM_REPORT_SETTINGS,
  SYSTEM_SETTINGS,
  INTERFACE_SETTINGS,
} from './platform/settings/catalogue';
export { defineSetting } from './platform/settings/definition';
export type { SettingDefinition, OverridePolicy } from './platform/settings/definition';
export { allocateProcessNumber, PROCESS_TYPES } from './platform/numbering/numbering.service';
export type { ProcessType } from './platform/numbering/numbering.service';
export * from './platform/rights/engine';
export * from './platform/search';
export * from './platform/views';
export * from './platform/retention';
export * from './platform/languages';
export * from './platform/privacy';
export * from './platform/imports';
export * from './platform/problems';
export * from './platform/error-log';
export * from './platform/processors';
export * from './platform/interfaces';
export * from './platform/backups';
export { CREATE_TYPES, PAGES, pageForPath, type PageAccess, type PageDef, type PageSection } from './platform/navigation/pages';
export * from './modules/auth';
export * from './modules/access';
export * from './modules/hr';
export * from './modules/locations';
export * from './modules/roster';
export * from './modules/tasks';
export * from './modules/time';
export { levelOf, PERMISSION_LEVELS, type PermissionLevel } from './platform/rights/catalogue';
export {
  activateDueGoLives,
  approveGoLive,
  createHotel,
  endParallelRuns,
  getUnit,
  listUnits,
  listUnitsInScope,
  rollout,
  setModuleRowStage,
  updateUnit,
  type GoLiveLogEntry,
  type ModuleRowView,
  type RolloutView,
  type UnitDetail,
  type UnitSummary,
} from './modules/units/units.service';
export { MODULE_ROWS, moduleRow, type ModuleRow } from './modules/units/module-rows';
export { berlinDate, berlinDayEnd, berlinDayStart, berlinDayTime, berlinTime } from './platform/dates';
export { releaseVersion } from './platform/release';
export {
  announceUpload,
  cleanupUploads,
  fileDetail,
  openPicture,
  openVersion,
  removeFromRecord,
  updateFile,
  type FileChange,
  type FileDetail,
  type FileVersionView,
  recordFiles,
  scanBlob,
  uploadContent,
  uploadExpectation,
  type AnnounceInput,
  type AnnounceResult,
  type DuplicateOffer,
  type FileContent,
  type FileTile,
  type RecordFiles,
  type UploadLimits,
} from './platform/files/files.service';
export { FILE_KINDS, type FileKindKey } from './platform/files/catalogue';
export {
  documentTypeRules,
  setDocumentTypeRules,
  type DocumentTypeOption,
  type DocumentTypeRulesView,
  type ValidityMode,
} from './platform/files/document-types';
export { unitLogo, type LogoVariant } from './platform/files/logo';
