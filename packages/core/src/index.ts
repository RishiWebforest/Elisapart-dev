// Public surface of @elisapart/core. apps/* import from here (and '@elisapart/core/jobs'), never
// from Prisma or src/generated directly.
export { withScope, systemScope } from './db/scope';
export type { Scope, ScopeOptions, Tx } from './db/scope';
export { disconnectDb } from './db/client';
export { AppError, isAppError } from './platform/errors';
export type { ErrorDetail } from './platform/errors';
export { newId, isUuidV7 } from './platform/ids';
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
export type { AuditInput, AuditChange, AuditAction, SensitiveAccessInput } from './platform/audit/audit.service';
export { getSetting, setSetting, settingByKey } from './platform/settings/settings.service';
export { AUTH_SETTINGS, ADMIN_SETTINGS } from './platform/settings/catalogue';
export { defineSetting } from './platform/settings/definition';
export type { SettingDefinition, OverridePolicy } from './platform/settings/definition';
export { allocateProcessNumber, PROCESS_TYPES } from './platform/numbering/numbering.service';
export type { ProcessType } from './platform/numbering/numbering.service';
export * from './platform/rights/engine';
export * from './modules/auth';
export { listUnitsInScope } from './modules/units/units.service';
