// The audit writer (docs/plans/foundation.md X-1…X-5; area 02 AuditEntry). Called by core services in
// the same transaction as the change, so an audited change without its entry cannot exist.
// The tables are append-only for everyone (grant and trigger).
import type { Tx } from '../../db/scope';
import type { Actor } from '../actor';
import { currentContext } from '../context';
import { newId } from '../ids';
import { assertRecordType, type RecordType } from '../registry/record-types';

export type AuditAction =
  | 'CREATE'
  | 'UPDATE'
  | 'STATUS_CHANGE'
  | 'ARCHIVE'
  | 'RESTORE'
  | 'DELETE'
  | 'ANONYMISE'
  | 'LINK'
  | 'UNLINK'
  | 'APPROVE'
  | 'REJECT'
  | 'RETURN'
  | 'REOPEN'
  | 'EXPORT'
  | 'DOWNLOAD'
  | 'SEND'
  | 'CONFIG_CHANGE';

export interface AuditChange {
  field: string;
  old: unknown;
  new: unknown;
  /** Key of the protected field, when the value is one: viewers without its reveal right see "changed". */
  sensitivity?: string;
}

export interface AuditInput {
  /** null = a group-level change (users, rights, central lists). */
  unitId: string | null;
  module: string;
  /** A registered record type (rule X-10; `platform/registry`). */
  entityType: RecordType;
  entityId: string;
  /** The record whose history shows the entry; defaults to the entity itself. */
  root?: { entityType: RecordType; entityId: string };
  processNumber?: string;
  action: AuditAction;
  changes?: AuditChange[];
  reason?: string;
  ip?: string;
}

export async function writeAudit(tx: Tx, actor: Actor, input: AuditInput): Promise<string> {
  assertRecordType(input.entityType);
  if (input.root) assertRecordType(input.root.entityType);
  const id = newId();
  // createMany inserts without reading the row back: a hotel-scoped actor may write a group-level
  // entry about their own action (unit_id null) but may not read group-level entries.
  await tx.auditEntry.createMany({
    data: {
      id,
      unitId: input.unitId,
      actorType: actor.type,
      actorUserId: actor.userId,
      actorLabel: actor.label,
      interfaceKey: actor.interfaceKey ?? null,
      actingForUserId: actor.actingForUserId ?? null,
      supportAccessGrantId: (input.unitId ? actor.supportAccessGrants?.get(input.unitId) : undefined) ?? actor.supportAccessGrantId ?? null,
      module: input.module,
      entityType: input.entityType,
      entityId: input.entityId,
      rootEntityType: input.root?.entityType ?? input.entityType,
      rootEntityId: input.root?.entityId ?? input.entityId,
      processNumber: input.processNumber ?? null,
      action: input.action,
      changes: (input.changes ?? []) as object[],
      reason: input.reason ?? null,
      requestId: currentContext()?.requestId ?? newId(),
      ip: input.ip ?? null,
    },
  });
  // Slice 2f (SE-8, X-14): every change of a searchable record queues its search row, in this transaction.
  const { queueSearchIndex } = await import('../search/index.service');
  await queueSearchIndex(tx, input.entityType, input.entityId);
  if (input.root && (input.root.entityType !== input.entityType || input.root.entityId !== input.entityId))
    await queueSearchIndex(tx, input.root.entityType, input.root.entityId);
  return id;
}

/** Field-by-field difference of two plain records, for the `changes` of an UPDATE entry. */
export function diffChanges<T extends Record<string, unknown>>(
  before: T,
  after: T,
  sensitivity: Partial<Record<keyof T, string>> = {},
): AuditChange[] {
  const changes: AuditChange[] = [];
  for (const field of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const [oldValue, newValue] = [before[field], after[field]];
    if (JSON.stringify(oldValue) === JSON.stringify(newValue)) continue;
    const key = sensitivity[field as keyof T];
    changes.push({ field, old: oldValue ?? null, new: newValue ?? null, ...(key ? { sensitivity: key } : {}) });
  }
  return changes;
}

export type SensitiveAccessType =
  'VIEW_FIELD' | 'VIEW_RECORD' | 'DOWNLOAD_FILE' | 'EXPORT' | 'REVEAL_MASKED' | 'VIEW_AS_START' | 'VIEW_AS_END' | 'SUPPORT_ACCESS';

export interface SensitiveAccessInput {
  unitId: string | null;
  userId: string;
  accessType: SensitiveAccessType;
  fieldKey?: string;
  permissionKey?: string;
  subjectEmployeeId?: string;
  entityType?: RecordType;
  entityId?: string;
  /** The file version read (slice 2c, FL-9). No foreign key: the log outlives a deleted file. */
  fileVersionId?: string;
  viaDelegation?: boolean;
  supportAccessGrantId?: string;
  viewAsSessionId?: string;
}

/** Logs a read of sensitive data (HR-23, PLAT-71). There is no feed to the data subject. */
export async function recordSensitiveAccess(tx: Tx, input: SensitiveAccessInput): Promise<void> {
  if (input.entityType !== undefined) assertRecordType(input.entityType);
  const context = currentContext();
  await tx.sensitiveAccess.createMany({
    data: {
      id: newId(),
      unitId: input.unitId,
      userId: input.userId,
      accessType: input.accessType,
      fieldKey: input.fieldKey ?? null,
      permissionKey: input.permissionKey ?? null,
      subjectEmployeeId: input.subjectEmployeeId ?? null,
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
      fileVersionId: input.fileVersionId ?? null,
      viaDelegation: input.viaDelegation ?? false,
      supportAccessGrantId:
        input.supportAccessGrantId ??
        (input.unitId ? context?.supportAccessGrants?.[input.unitId] : undefined) ??
        context?.supportAccessGrantId ??
        null,
      viewAsSessionId: input.viewAsSessionId ?? context?.viewAsSessionId ?? null,
      requestId: context?.requestId ?? newId(),
    },
  });
}
