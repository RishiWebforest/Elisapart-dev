// Public surface of @elisapart/core. apps/* import from here (and '@elisapart/core/jobs'), never
// from Prisma or src/generated directly.
export { withScope, systemScope } from './db/scope';
export type { Scope, ScopeOptions, Tx } from './db/scope';
export { disconnectDb } from './db/client';
export { AppError, isAppError } from './platform/errors';
export type { ErrorDetail } from './platform/errors';
export { newId, isUuidV7 } from './platform/ids';
export { logger } from './platform/logger';
export { checkDatabase } from './platform/health';
export { listUnitsInScope } from './modules/units/units.service';
