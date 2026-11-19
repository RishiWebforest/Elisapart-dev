// The permission catalogue in one place (docs/plans/architecture-permissions.md §a–§c). Pure data: the
// seed and the rights engine read it, nothing here touches the database.
//
// allowedRecordScopes follows one rule: ALL plus every scope the row's default profiles use. The few rows
// where the document names a further scope carry a comment saying so.
import { absencePermissions } from './absence';
import { accountingPermissions } from './accounting';
import { adminPermissions } from './admin';
import { budgetPermissions } from './budget';
import { complaintsPermissions } from './complaints';
import { contractsPermissions } from './contracts';
import { conversationsPermissions } from './conversations';
import { emergencyPermissions } from './emergency';
import { hrPermissions } from './hr';
import { knowledgePermissions } from './knowledge';
import { maxPermissions } from './max';
import { mediaPermissions } from './media';
import { meetingsPermissions } from './meetings';
import { noticesPermissions } from './notices';
import { payrollPermissions } from './payroll';
import { platformPermissions } from './platform';
import { purchasingPermissions } from './purchasing';
import { reportsPermissions } from './reports';
import { rosterPermissions } from './roster';
import { stockPermissions } from './stock';
import { tasksPermissions } from './tasks';
import { technologyPermissions } from './technology';
import { timePermissions } from './time';
import { trainingPermissions } from './training';
import { MODULE_KEYS } from './types';
import type { ModuleKey, PermissionDef } from './types';

// A Record over ModuleKey, so a module added to MODULE_KEYS without a catalogue file fails the typecheck.
const BY_MODULE: Record<ModuleKey, readonly PermissionDef[]> = {
  platform: platformPermissions,
  admin: adminPermissions,
  hr: hrPermissions,
  tasks: tasksPermissions,
  roster: rosterPermissions,
  time: timePermissions,
  absence: absencePermissions,
  max: maxPermissions,
  payroll: payrollPermissions,
  accounting: accountingPermissions,
  budget: budgetPermissions,
  purchasing: purchasingPermissions,
  stock: stockPermissions,
  technology: technologyPermissions,
  contracts: contractsPermissions,
  notices: noticesPermissions,
  knowledge: knowledgePermissions,
  meetings: meetingsPermissions,
  training: trainingPermissions,
  conversations: conversationsPermissions,
  complaints: complaintsPermissions,
  media: mediaPermissions,
  reports: reportsPermissions,
  emergency: emergencyPermissions,
};

/** Every permission, modules in MODULE_KEYS order, rows in the document's order. */
export const CATALOGUE: readonly PermissionDef[] = MODULE_KEYS.flatMap((module) => BY_MODULE[module]);

const BY_KEY: ReadonlyMap<string, PermissionDef> = new Map(CATALOGUE.map((permission) => [permission.key, permission]));

export function permissionByKey(key: string): PermissionDef | undefined {
  return BY_KEY.get(key);
}

export { PROTECTED_FIELDS } from './protected-fields';
export { levelOf, PERMISSION_LEVELS, READ_LEVEL_KEYS, APPROVE_LEVEL_KEYS, type PermissionLevel } from './levels';
export * from './types';
