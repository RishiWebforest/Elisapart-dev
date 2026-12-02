// How an audit entry leaves core (slice 2d, rules HI-2, HI-3; foundation X-4): the same shape for a
// record's History panel (COM-16) and the audit search (SA-13). Ids among the old and new values are
// named (a person, a hotel, a list value, …); a value of a protected field shows only to who holds its
// reveal right, others read "changed" (OQ-79), and every value shown that way is written to the access
// log (HR-23).
import type { Tx } from '../../db/scope';
import { isUuid } from '../lists';
import { PROTECTED_FIELDS } from '../rights/catalogue/protected-fields';
import { protectedField, canReveal } from '../rights/engine/fields';
import type { AuthContext } from '../rights/engine/types';
import { recordSensitiveAccess } from './audit.service';

const PROTECTED_KEYS = new Set(PROTECTED_FIELDS.map((field) => field.key));

export type ActorKind = 'USER' | 'SYSTEM' | 'INTERFACE' | 'EXTERNAL_USER' | 'SUPPORT';

export interface EntryChange {
  field: string;
  /** null when hidden (`hidden`), or when the value was empty. */
  old: unknown;
  new: unknown;
  /** The value is protected and the reader may not see it: show "changed". */
  hidden?: true;
}

export interface EntryView {
  id: string;
  at: string;
  unitId: string | null;
  actor: { kind: ActorKind; label: string; userId: string | null; interfaceKey: string | null };
  /** "as substitute for …" (step 3) */
  actingFor: string | null;
  /** The change was made with a support access. */
  support: boolean;
  module: string;
  action: string;
  /** The kind of record the entry is about: the record itself or a part of it. */
  entity: string;
  entityId: string;
  rootType: string;
  rootId: string;
  processNumber: string | null;
  changes: EntryChange[];
  reason: string | null;
  /** Names of the ids among the values and of the record parts: id → name. */
  names: Record<string, string>;
}

export interface RawEntry {
  id: string;
  occurredAt: Date;
  unitId: string | null;
  actorType: ActorKind;
  actorUserId: string | null;
  actorLabel: string;
  interfaceKey: string | null;
  actingForUserId: string | null;
  supportAccessGrantId: string | null;
  module: string;
  entityType: string;
  entityId: string;
  rootEntityType: string;
  rootEntityId: string;
  processNumber: string | null;
  action: string;
  changes: unknown;
  reason: string | null;
}

/** The columns of `audit.entries` as `RawEntry`, for raw reads. */
export const ENTRY_COLUMNS = `id, occurred_at AS "occurredAt", unit_id AS "unitId", actor_type::text AS "actorType",
  actor_user_id AS "actorUserId", actor_label AS "actorLabel", interface_key AS "interfaceKey",
  acting_for_user_id AS "actingForUserId", support_access_grant_id AS "supportAccessGrantId", module,
  entity_type AS "entityType", entity_id AS "entityId", root_entity_type AS "rootEntityType",
  root_entity_id AS "rootEntityId", process_number AS "processNumber", action::text AS action, changes, reason`;

interface StoredChange {
  field: string;
  old: unknown;
  new: unknown;
  sensitivity?: string;
}

const storedChanges = (changes: unknown): StoredChange[] =>
  Array.isArray(changes) ? (changes as StoredChange[]).filter((c) => c && typeof c.field === 'string') : [];

/** Every id among the values (also inside lists), to be named in one read per table. */
function idsIn(value: unknown, into: Set<string>): void {
  if (typeof value === 'string') {
    if (isUuid(value)) into.add(value);
  } else if (Array.isArray(value)) for (const item of value) idsIn(item, into);
}

/** Names the ids: people, hotels, list values, employees, files, departments, roles, tasks, templates, task series. */
export async function nameIds(tx: Tx, ids: string[], locale: string): Promise<Record<string, string>> {
  if (ids.length === 0) return {};
  const names: Record<string, string> = {};
  const where = { id: { in: ids } };
  const [users, units, values, employees, files, departments, unitDepartments, roles, tasks, templates, series] = [
    await tx.user.findMany({ where, select: { id: true, displayName: true } }),
    await tx.unit.findMany({ where, select: { id: true, name: true } }),
    await tx.masterValue.findMany({ where, select: { id: true, label: true } }),
    await tx.employee.findMany({ where, select: { id: true, firstName: true, lastName: true } }),
    await tx.file.findMany({ where, select: { id: true, title: true } }),
    await tx.department.findMany({ where, select: { id: true, name: true } }),
    await tx.unitDepartment.findMany({ where, select: { id: true, department: { select: { name: true } } } }),
    await tx.role.findMany({ where, select: { id: true, name: true } }),
    await tx.task.findMany({ where, select: { id: true, number: true, title: true } }),
    await tx.template.findMany({ where, select: { id: true, name: true } }),
    await tx.taskSeries.findMany({ where, select: { id: true, title: true } }),
  ];
  for (const row of users) names[row.id] = row.displayName;
  for (const row of units) names[row.id] = row.name;
  for (const row of values) names[row.id] = row.label;
  for (const row of employees) names[row.id] = `${row.firstName} ${row.lastName}`;
  for (const row of files) names[row.id] = row.title;
  for (const row of departments) names[row.id] = row.name;
  for (const row of unitDepartments) names[row.id] = row.department.name;
  for (const row of roles) {
    const label = row.name as Record<string, string> | null;
    names[row.id] = label?.[locale] ?? label?.de ?? '';
  }
  for (const row of tasks) names[row.id] = `${row.number} · ${row.title}`;
  for (const row of templates) names[row.id] = row.name;
  for (const row of series) names[row.id] = row.title;
  return names;
}

/**
 * The entries as they leave core. Hides protected values the reader may not see and logs those it
 * shows. `log` is false where nothing is shown yet (an export logs once for itself).
 */
export async function presentEntries(tx: Tx, ctx: AuthContext, rows: RawEntry[], options: { log?: boolean } = {}): Promise<EntryView[]> {
  const ids = new Set<string>();
  const views: EntryView[] = [];
  const shown: Array<{ unitId: string | null; fieldKey: string; entityType: string; entityId: string }> = [];
  // Review 05, F-17 (decision 8): an entry about a personnel document the reader may not open is left out,
  // as the record itself is (an internal document, a warning); asked once per document.
  const documents = new Map<string, boolean>();
  const opens = async (id: string) => {
    if (!documents.has(id)) {
      const { readsPersonnelDocument } = await import('../../modules/hr/personnel.service');
      documents.set(id, await readsPersonnelDocument(tx, ctx, id));
    }
    return documents.get(id) === true;
  };
  // Review 06, F-05: the same for the file of such a document (its titles, the note of a new version).
  const files = new Map<string, boolean>();
  const opensFile = async (fileId: string) => {
    if (!files.has(fileId)) {
      const links = await tx.fileLink.findMany({ where: { fileId, entityType: 'PersonnelDocument' }, select: { entityId: true } });
      let ok = true;
      for (const link of links) if (!(await opens(link.entityId))) ok = false;
      files.set(fileId, ok);
    }
    return files.get(fileId) === true;
  };
  for (const row of rows) {
    if (row.entityType === 'PersonnelDocument' && !(await opens(row.entityId))) continue;
    if (row.rootEntityType === 'PersonnelDocument' && !(await opens(row.rootEntityId))) continue;
    if (row.entityType === 'File' && !(await opensFile(row.entityId))) continue;
    if (row.rootEntityType === 'File' && !(await opensFile(row.rootEntityId))) continue;
    const changes: EntryChange[] = [];
    let anyHidden = false;
    for (const change of storedChanges(row.changes)) {
      if (change.sensitivity) {
        const definition = PROTECTED_KEYS.has(change.sensitivity) ? protectedField(change.sensitivity) : null;
        const subject = {
          unitId: row.unitId,
          subjectEmployeeId: row.entityType === 'Employee' ? row.entityId : null,
          subjectUserId: row.entityType === 'User' ? row.entityId : null,
        };
        if (!definition || !canReveal(ctx, definition, subject)) {
          changes.push({ field: change.field, old: null, new: null, hidden: true });
          anyHidden = true;
          continue;
        }
        shown.push({ unitId: row.unitId, fieldKey: change.sensitivity, entityType: row.entityType, entityId: row.entityId });
      }
      idsIn(change.old, ids);
      idsIn(change.new, ids);
      changes.push({ field: change.field, old: change.old ?? null, new: change.new ?? null });
    }
    if (row.actingForUserId) ids.add(row.actingForUserId);
    ids.add(row.rootEntityId);
    if (row.entityId !== row.rootEntityId) ids.add(row.entityId);
    views.push({
      id: row.id,
      at: row.occurredAt.toISOString(),
      unitId: row.unitId,
      actor: { kind: row.actorType, label: row.actorLabel, userId: row.actorUserId, interfaceKey: row.interfaceKey },
      actingFor: row.actingForUserId,
      support: row.supportAccessGrantId !== null,
      module: row.module,
      action: row.action,
      entity: row.entityType,
      entityId: row.entityId,
      rootType: row.rootEntityType,
      rootId: row.rootEntityId,
      processNumber: row.processNumber,
      changes,
      // F-17: the reason of a change whose value is hidden is hidden with it (it often names the value).
      reason: anyHidden ? null : row.reason,
      names: {},
    });
  }
  const names = await nameIds(tx, [...ids], ctx.principal.locale);
  for (const view of views) {
    const own: Record<string, string> = {};
    const add = (id: unknown) => {
      if (typeof id === 'string' && names[id] !== undefined) own[id] = names[id];
    };
    for (const change of view.changes) for (const value of [change.old, change.new].flat()) add(value);
    add(view.actingFor);
    add(view.rootId);
    add(view.entityId);
    view.names = own;
    if (view.actingFor) view.actingFor = names[view.actingFor] ?? null;
  }
  if (options.log !== false) {
    const reader = ctx.viewAs?.admin?.principal.userId ?? ctx.principal.userId;
    for (const item of shown) {
      await recordSensitiveAccess(tx, {
        unitId: item.unitId,
        userId: reader,
        accessType: 'REVEAL_MASKED',
        fieldKey: item.fieldKey,
        entityType: item.entityType as never,
        entityId: item.entityId,
        subjectEmployeeId: item.entityType === 'Employee' ? item.entityId : undefined,
      });
    }
  }
  return views;
}
