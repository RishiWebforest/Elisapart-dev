// Document types (slice 2c, decision D-11, rule DT-1): the values of the master list `document-type`,
// kept on "Master data" like every list, each with its file rules in `document_types` (in 2c: whether a
// validity date is not used, optional or required, and the retention category). A value without a row
// uses no validity date and its place's retention category.
import type { Tx } from '../../db/scope';
import { withScope } from '../../db/scope';
import { writeAudit } from '../audit/audit.service';
import { isCalendarDay } from '../dates';
import { AppError } from '../errors';
import { isUuid } from '../lists';
import { lockMasterList } from '../locks';
import { assertValueUsable } from '../masterdata/masterdata.service';
import { authorize } from '../rights/engine/authorize';
import { actorOf, scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';
import { RETENTION_CATEGORIES } from './catalogue';

export const DOCUMENT_TYPE_LIST = 'document-type';
export type ValidityMode = 'NONE' | 'OPTIONAL' | 'REQUIRED';

export interface DocumentTypeOption {
  id: string;
  code: string;
  label: string;
  labelEn: string | null;
  local: boolean;
  validity: ValidityMode;
}

const english = (labels: unknown): string | null => {
  const value = (labels as { en?: unknown } | null)?.en;
  return typeof value === 'string' && value.trim() ? value : null;
};

/** The types a file in this hotel can have: active central values and the hotel's own. */
export async function documentTypesFor(tx: Tx, unitId: string): Promise<DocumentTypeOption[]> {
  const rows = await tx.masterValue.findMany({
    where: { listKey: DOCUMENT_TYPE_LIST, active: true, OR: [{ unitId: null }, { unitId }] },
    orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }, { id: 'asc' }],
    select: { id: true, code: true, label: true, labels: true, unitId: true, documentType: { select: { validityDateMode: true } } },
  });
  return rows.map((row) => ({
    id: row.id,
    code: row.code,
    label: row.label,
    labelEn: english(row.labels),
    local: row.unitId !== null,
    validity: row.documentType?.validityDateMode ?? 'NONE',
  }));
}

export interface TypeRules {
  validity: ValidityMode;
  retentionCategory: string | null;
}

/** A type usable in the hotel, with its rules; `VALIDATION_ERROR` on the field otherwise. */
export async function usableType(tx: Tx, unitId: string, valueId: string, field: string): Promise<TypeRules & { label: string }> {
  const label = await assertValueUsable(tx, DOCUMENT_TYPE_LIST, unitId, valueId, field);
  const row = await tx.documentType.findUnique({ where: { valueId }, select: { validityDateMode: true, retentionCategoryKey: true } });
  return { label, validity: row?.validityDateMode ?? 'NONE', retentionCategory: row?.retentionCategoryKey ?? null };
}

/**
 * FL-12 (review 04, F-20): the rules of the type a file has already. A file keeps its document type
 * after the type was deactivated, so a new version and a new title are still accepted; only choosing a
 * type goes through `usableType`.
 */
export async function rulesOfKeptType(tx: Tx, valueId: string): Promise<TypeRules> {
  const row = await tx.documentType.findUnique({ where: { valueId }, select: { validityDateMode: true, retentionCategoryKey: true } });
  return { validity: row?.validityDateMode ?? 'NONE', retentionCategory: row?.retentionCategoryKey ?? null };
}

/** DT-1: a validity date as the type wants it: refused when the type uses none, missing when required. */
export function checkValidity(
  rules: { validity: ValidityMode },
  validUntil: string | null | undefined,
  field = 'validUntil',
): string | null {
  const day = validUntil?.trim() || null;
  if (day !== null && !isCalendarDay(day)) {
    throw new AppError('VALIDATION_ERROR', 400, 'Not a date.', [{ field, code: 'invalid_date', message: 'YYYY-MM-DD' }]);
  }
  if (rules.validity === 'REQUIRED' && !day) {
    throw new AppError('VALIDATION_ERROR', 400, 'This document type needs a validity date.', [
      { field, code: 'required', message: 'Required' },
    ]);
  }
  if (rules.validity === 'NONE' && day) {
    throw new AppError('VALIDATION_ERROR', 400, 'This document type has no validity date.', [
      { field, code: 'not_used', message: 'Not used' },
    ]);
  }
  return day;
}

export interface DocumentTypeRulesView {
  valueId: string;
  validity: ValidityMode;
  retentionCategory: string | null;
  /** Step 3, part 2: offered in the personnel file; disciplinary; asked for at onboarding. */
  personnel: boolean;
  sensitivity: 'NORMAL' | 'DISCIPLINARY';
  requiredAtOnboarding: boolean;
  version: number;
  categories: Array<{ key: string; label: { de: string; en: string } }>;
}

/** The file rules of a value of the list (for its detail on "Master data"). Reading needs the value to be readable. */
export async function documentTypeRules(ctx: AuthContext, valueId: string): Promise<DocumentTypeRulesView> {
  if (!isUuid(valueId)) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
  return withScope(scopeOf(ctx), async (tx) => {
    const value = await tx.masterValue.findUnique({ where: { id: valueId }, select: { listKey: true } });
    if (!value || value.listKey !== DOCUMENT_TYPE_LIST) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
    const row = await tx.documentType.findUnique({ where: { valueId } });
    return {
      valueId,
      validity: row?.validityDateMode ?? 'NONE',
      retentionCategory: row?.retentionCategoryKey ?? null,
      personnel: row?.personnel ?? false,
      sensitivity: row?.sensitivity ?? 'NORMAL',
      requiredAtOnboarding: row?.requiredAtOnboarding ?? false,
      version: row?.version ?? 0,
      categories: RETENTION_CATEGORIES.map((category) => ({ key: category.key, label: category.label })),
    };
  });
}

/**
 * DT-1: changes the file rules of a document type, with the right that changes the value itself
 * (central: `admin.master_data_central`; a hotel's own: `admin.master_data_local` there).
 */
export async function setDocumentTypeRules(
  ctx: AuthContext,
  valueId: string,
  input: {
    validity: ValidityMode;
    retentionCategory?: string | null;
    /** Left out: unchanged. */
    personnel?: boolean;
    sensitivity?: 'NORMAL' | 'DISCIPLINARY';
    requiredAtOnboarding?: boolean;
    version: number;
  },
): Promise<DocumentTypeRulesView> {
  if (ctx.viewAs) throw new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
  if (!isUuid(valueId)) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
  if (input.retentionCategory && !RETENTION_CATEGORIES.some((category) => category.key === input.retentionCategory)) {
    throw new AppError('VALIDATION_ERROR', 400, 'Unknown retention category.', [
      { field: 'retentionCategory', code: 'unknown', message: 'Unknown' },
    ]);
  }
  await withScope(scopeOf(ctx), async (tx) => {
    await lockMasterList(tx, DOCUMENT_TYPE_LIST, 'shared');
    const value = await tx.masterValue.findUnique({ where: { id: valueId }, select: { listKey: true, unitId: true, label: true } });
    if (!value || value.listKey !== DOCUMENT_TYPE_LIST) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
    const central = value.unitId === null;
    const right = central ? 'admin.master_data_central' : 'admin.master_data_local';
    const info = central ? ctx.grants.group.get(right) : ctx.grants.units.get(value.unitId as string)?.get(right);
    if (!info || info.missing.length > 0 || info.scopes.length === 0) {
      throw new AppError('PERMISSION_DENIED', 403, 'Changing this document type needs the right to keep its list.');
    }
    await tx.$queryRaw`SELECT 1 AS locked FROM document_types WHERE value_id = ${valueId}::uuid FOR UPDATE`;
    const before = await tx.documentType.findUnique({ where: { valueId } });
    if ((before?.version ?? 0) !== input.version) throw new AppError('VERSION_CONFLICT', 409, 'The document type was changed meanwhile.');
    const personnel = input.personnel ?? before?.personnel ?? false;
    const sensitivity = input.sensitivity ?? before?.sensitivity ?? 'NORMAL';
    // Review 05, F-05 (decision 6): the marks of the personnel file are Central's. A hotel's own type cannot
    // change them; "disciplinary" needs the warning right and stays as it is while documents use the type.
    const marksChange =
      personnel !== (before?.personnel ?? false) ||
      sensitivity !== (before?.sensitivity ?? 'NORMAL') ||
      (input.requiredAtOnboarding !== undefined && input.requiredAtOnboarding !== (before?.requiredAtOnboarding ?? false));
    if (marksChange) {
      const group = ctx.grants.group.get('admin.master_data_central');
      if (!group || group.missing.length > 0 || group.scopes.length === 0) {
        throw new AppError('PERMISSION_DENIED', 403, 'The marks of the personnel file are set by Central.');
      }
    }
    if (sensitivity !== (before?.sensitivity ?? 'NORMAL')) {
      await authorize(tx, ctx, 'hr.disciplinary_manage', { unitId: 'ANY', access: 'write' });
      const filed = await tx.personnelDocument.count({ where: { documentTypeId: valueId } });
      if (filed > 0) throw new AppError('INVALID_STATE', 409, 'Documents are filed under this type; its sensitivity stays.');
    }
    // Asked for at onboarding only as a type of the personnel file (the database checks it too).
    const requiredAtOnboarding = personnel && (input.requiredAtOnboarding ?? before?.requiredAtOnboarding ?? false);
    const data = {
      validityDateMode: input.validity,
      retentionCategoryKey: input.retentionCategory ?? null,
      personnel,
      sensitivity,
      requiredAtOnboarding,
      updatedById: ctx.principal.userId,
    };
    if (before) await tx.documentType.update({ where: { valueId }, data: { ...data, version: { increment: 1 } } });
    else await tx.documentType.create({ data: { valueId, ...data } });
    // Review 05, F-38 (RT-7): a new category reaches the files of this type that exist already. A type that
    // names none any more leaves each file in the category it has.
    if (data.retentionCategoryKey && data.retentionCategoryKey !== (before?.retentionCategoryKey ?? null))
      await tx.file.updateMany({ where: { documentTypeId: valueId }, data: { retentionCategoryKey: data.retentionCategoryKey } });
    await writeAudit(tx, actorOf(ctx, value.unitId), {
      unitId: value.unitId,
      module: 'admin',
      entityType: 'MasterValue',
      entityId: valueId,
      action: 'UPDATE',
      changes: [
        ...((before?.validityDateMode ?? 'NONE') !== input.validity
          ? [{ field: 'validity', old: before?.validityDateMode ?? 'NONE', new: input.validity }]
          : []),
        ...((before?.retentionCategoryKey ?? null) !== (input.retentionCategory ?? null)
          ? [{ field: 'retentionCategory', old: before?.retentionCategoryKey ?? null, new: input.retentionCategory ?? null }]
          : []),
        ...((before?.personnel ?? false) !== personnel ? [{ field: 'personnel', old: before?.personnel ?? false, new: personnel }] : []),
        ...((before?.sensitivity ?? 'NORMAL') !== sensitivity
          ? [{ field: 'sensitivity', old: before?.sensitivity ?? 'NORMAL', new: sensitivity }]
          : []),
        ...((before?.requiredAtOnboarding ?? false) !== requiredAtOnboarding
          ? [{ field: 'requiredAtOnboarding', old: before?.requiredAtOnboarding ?? false, new: requiredAtOnboarding }]
          : []),
      ],
    });
  });
  return documentTypeRules(ctx, valueId);
}
