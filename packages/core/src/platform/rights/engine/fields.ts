// Step 5 of the authorisation order: protected fields (permissions §c; foundation plan R-15, R-16).
// A value the reader may not see is left out of the data and listed with its replacement text, so
// the API, exports and notifications all show the same thing.
import type { Tx } from '../../../db/scope';
import { recordSensitiveAccess } from '../../audit/audit.service';
import { PROTECTED_FIELDS } from '../catalogue';
import type { ProtectedFieldDef } from '../catalogue/types';
import { recordPasses } from './authorize';
import type { AuthContext, GrantInfo, RecordFacts } from './types';
import type { RecordType } from '../../registry/record-types';

export interface FieldSubject {
  /** The record's unit; null for records that belong to no unit. */
  unitId: string | null;
  record?: RecordFacts;
  /** Whose data it is, to decide "the subject sees their own value". */
  subjectUserId?: string | null;
  subjectEmployeeId?: string | null;
  /** A registered record type (rule X-10). */
  entityType?: RecordType;
  entityId?: string;
  /**
   * Review 01 F-20, R5 (step 3, part 2): a field the subject sees "if marked employee-visible" or "after
   * release". False: this row is not marked (an internal disciplinary document, a payroll document not yet
   * released), so the subject sees it only by the rights, like anyone else. Left out: the subject sees it.
   */
  shownToSubject?: boolean;
  /** No hotel named: the right held in any hotel counts (only for fields the reader reaches through another check). */
  anyUnit?: boolean;
}

export interface HiddenField {
  field: string;
  /** Replacement text in the reader's language, or null when the field is simply left out. */
  text: string | null;
  /** In lists: how many rows have the value hidden. */
  rows?: number;
}

export function protectedField(key: string): ProtectedFieldDef {
  const definition = PROTECTED_FIELDS.find((field) => field.key === key);
  if (!definition) throw new Error(`protected field ${key} is not in the catalogue`);
  return definition;
}

/**
 * The grant that decides, in the subject's hotel. Review 05, F-01 (decision 2): no hotel named means the
 * group's grant only; "the right in any hotel" is used only where a field asks for it (`anyUnit`, the IP
 * addresses of accounts the reader may see), never for a person's salary or bank details.
 */
function effectiveAt(ctx: AuthContext, key: string, unitId: string | null, anyUnit = false): GrantInfo | undefined {
  const usable = (info: GrantInfo | undefined) => (info && info.missing.length === 0 && info.scopes.length > 0 ? info : undefined);
  if (unitId) return usable(ctx.grants.units.get(unitId)?.get(key));
  if (anyUnit)
    for (const map of ctx.grants.units.values()) {
      const info = usable(map.get(key));
      if (info) return info;
    }
  return usable(ctx.grants.group.get(key));
}

/**
 * May this reader see the value? The subject always sees their own where the field says so. Not in
 * a view as another person (V-9; review 01, F-11): there the viewed person's own value shows only
 * if the viewing admin may reveal it with their own rights.
 */
export function canReveal(ctx: AuthContext, definition: ProtectedFieldDef, subject: FieldSubject): boolean {
  const isSubject =
    (subject.subjectUserId != null && subject.subjectUserId === ctx.principal.userId) ||
    (subject.subjectEmployeeId != null && subject.subjectEmployeeId === ctx.principal.employeeId);
  if (definition.selfVisible && isSubject && subject.shownToSubject !== false) {
    if (!ctx.viewAs) return true;
    const admin = ctx.viewAs.admin;
    return admin
      ? revealedByRights({ ...ctx, principal: admin.principal, grants: admin.grants, viewAs: undefined }, definition, subject)
      : false;
  }
  return revealedByRights(ctx, definition, subject);
}

function revealedByRights(ctx: AuthContext, definition: ProtectedFieldDef, subject: FieldSubject): boolean {
  if (definition.reveal.kind !== 'PERMISSIONS') return false;

  const { allOf, recordScope } = definition.reveal;
  const record: RecordFacts = { ...subject.record, subjectEmployeeId: subject.subjectEmployeeId ?? subject.record?.subjectEmployeeId };
  return allOf.every((key, index) => {
    const info = effectiveAt(ctx, key, subject.unitId, subject.anyUnit);
    if (!info) return false;
    if (index === 0 && recordScope && !info.scopes.includes(recordScope)) return false;
    return recordPasses(ctx, info, { unitId: subject.unitId ?? 'ANY', record });
  });
}

async function replacementText(tx: Tx, ctx: AuthContext, definition: ProtectedFieldDef, unitId: string | null): Promise<string | null> {
  if (definition.maskStyle !== 'REPLACEMENT_TEXT') return null;
  const rules = await tx.fieldMaskRule.findMany({
    where: { fieldKey: definition.key, active: true, OR: [{ unitId: null }, ...(unitId ? [{ unitId }] : [])] },
  });
  const rule = rules.find((r) => r.unitId === unitId) ?? rules.find((r) => r.unitId === null);
  const texts = (rule?.replacementText ?? {}) as Record<string, string>;
  return texts[ctx.principal.locale] ?? texts.de ?? null;
}

export interface FieldProtection<T> {
  fieldKey: string;
  /** The properties of the row that hold the protected value. */
  paths: readonly (keyof T & string)[];
  subject: (row: T) => FieldSubject;
}

/**
 * Applies the field filter to rows about to leave core. Returns the rows without the hidden values
 * and the list for `meta.hiddenFields`. Reveals of logged fields are written to the access log.
 */
export async function protectFields<T extends Record<string, unknown>>(
  tx: Tx,
  ctx: AuthContext,
  rows: readonly T[],
  protections: readonly FieldProtection<T>[],
): Promise<{ rows: Partial<T>[]; hiddenFields: HiddenField[] }> {
  const result: Partial<T>[] = rows.map((row) => ({ ...row }));
  const hidden = new Map<string, HiddenField>();

  for (const protection of protections) {
    const definition = protectedField(protection.fieldKey);
    for (const [index, row] of rows.entries()) {
      const subject = protection.subject(row);
      const present = protection.paths.filter((path) => row[path] !== null && row[path] !== undefined);
      if (canReveal(ctx, definition, subject)) {
        if (definition.logAccess && present.length) {
          await recordSensitiveAccess(tx, {
            unitId: subject.unitId,
            // In a view the reader is the admin, not the viewed person (V-9).
            userId: ctx.viewAs?.adminUserId ?? ctx.principal.userId,
            ...(ctx.viewAs ? { viewAsSessionId: ctx.viewAs.viewAsSessionId } : {}),
            accessType: 'VIEW_FIELD',
            fieldKey: definition.key,
            subjectEmployeeId: subject.subjectEmployeeId ?? undefined,
            entityType: subject.entityType,
            entityId: subject.entityId,
          });
        }
        continue;
      }
      const text = await replacementText(tx, ctx, definition, subject.unitId);
      const hiddenPaths: readonly string[] = protection.paths;
      result[index] = Object.fromEntries(Object.entries(result[index] ?? {}).filter(([path]) => !hiddenPaths.includes(path))) as Partial<T>;
      for (const path of protection.paths) {
        const entry = hidden.get(path) ?? { field: path, text, rows: 0 };
        entry.rows = (entry.rows ?? 0) + 1;
        hidden.set(path, entry);
      }
    }
  }
  return { rows: result, hiddenFields: [...hidden.values()] };
}

/** A write that names a protected field needs its edit permission (422 FIELD_PROTECTED otherwise). */
export function mayEditField(ctx: AuthContext, fieldKey: string, subject: FieldSubject): boolean {
  const { editPermissionKey } = protectedField(fieldKey);
  if (!editPermissionKey) return false;
  const info = effectiveAt(ctx, editPermissionKey, subject.unitId, subject.anyUnit);
  return info !== undefined && recordPasses(ctx, info, { unitId: subject.unitId ?? 'ANY', record: subject.record });
}
