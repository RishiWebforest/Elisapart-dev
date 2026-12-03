// The personnel file (build step 3, part 2; docs/plans/employees.md, rules PF-1 to PF-8). A document is a
// row of `personnel_documents` with one file (the file's versions are the document's versions). The row
// is made first, with its type and its visibility (no default, PF-1); the file follows through the
// ordinary upload with the place `PersonnelDocument/file`, whose check is `personnelDocumentForFiles`. So
// every way to a file of the personnel file (viewer, download, pictures, search) asks the document's own
// rule (PF-2, PF-3): internal documents need their right, disciplinary documents theirs, and the person
// sees only what is marked for them.
import { withScope, type Tx } from '../../db/scope';
import { recordSensitiveAccess, writeAudit } from '../../platform/audit/audit.service';
import { SYSTEM_ACTOR, SYSTEM_USER_ID } from '../../platform/actor';
import { berlinDate } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { PAYROLL_CERTIFICATE_TYPE } from '../../platform/files/catalogue';
import { usableType } from '../../platform/files/document-types';
import { tilesOn, type FileTile } from '../../platform/files/files.service';
import { planFileReminders } from '../../platform/files/file-reminders';
import { cancelForFile } from '../../platform/acknowledgments/acknowledgments.service';
import type { FileActor, PlaceRecord } from '../../platform/files/places';
import { isUuid } from '../../platform/lists';
import { notify } from '../../platform/notifications/notify';
import { sameIdAgain } from '../../platform/same-id';
import { authorize, can } from '../../platform/rights/engine/authorize';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import { canReveal, protectedField } from '../../platform/rights/engine/fields';
import type { AuthContext } from '../../platform/rights/engine/types';
import { loadVisible } from './employees.service';
import { invalidState, lockEmployee, notFound, validation, versionConflict } from './shared';

const VIEW = 'hr.personnel_file_view';
const MANAGE = 'hr.personnel_file_manage';
const UPLOAD_OWN = 'hr.documents_upload_own';
const PAYROLL_UPLOAD = 'payroll.documents_upload';
const DISCIPLINARY_MANAGE = 'hr.disciplinary_manage';
export const PERSONNEL_PLACE = { recordType: 'PersonnelDocument', purpose: 'file' } as const;

export type PersonnelVisibility = 'EMPLOYEE_VISIBLE' | 'INTERNAL';
export type PersonnelSource = 'ADMIN' | 'EMPLOYEE' | 'PAYROLL_OFFICE';

export interface PersonnelType {
  id: string;
  label: string;
  labelEn: string | null;
  sensitivity: 'NORMAL' | 'DISCIPLINARY';
  validity: 'NONE' | 'OPTIONAL' | 'REQUIRED';
  requiredAtOnboarding: boolean;
}

export interface PersonnelDocumentView {
  id: string;
  employeeId: string;
  /** The hotel that holds the file. */
  unitId: string;
  version: number;
  type: PersonnelType;
  visibility: PersonnelVisibility;
  source: PersonnelSource;
  officialAt: string | null;
  createdAt: string;
  /** The file, once uploaded. */
  file: FileTile | null;
  validUntil: string | null;
  /** The reader may change type, visibility or "official", and remove it with a reason. */
  mayManage: boolean;
  /** PF-4: the person's own upload, not yet official: they may remove it themselves. */
  mayRemoveOwn: boolean;
}

export interface PersonnelFile {
  employeeId: string;
  documents: PersonnelDocumentView[];
  /** The personnel types the reader may file here (disciplinary ones only with their right). */
  types: PersonnelType[];
  /** Internal documents the reader cannot see: counted for who manages the file (the mask of `hr.file.internal`). */
  hiddenInternal: number;
  may: { add: boolean; internal: boolean };
}

const english = (labels: unknown): string | null => {
  const value = (labels as { en?: unknown } | null)?.en;
  return typeof value === 'string' && value.trim() ? value : null;
};
const readOnly = () => new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');

const docSelect = {
  id: true,
  unitId: true,
  employeeId: true,
  documentTypeId: true,
  fileId: true,
  visibility: true,
  source: true,
  officialAt: true,
  removedAt: true,
  createdById: true,
  createdAt: true,
  version: true,
  employee: { select: { firstName: true, lastName: true } },
  documentType: {
    select: {
      label: true,
      labels: true,
      documentType: { select: { sensitivity: true, validityDateMode: true, requiredAtOnboarding: true } },
    },
  },
  file: { select: { validUntil: true } },
} as const;
type DocRow = NonNullable<Awaited<ReturnType<typeof loadRow>>>;

const loadRow = (tx: Tx, id: string) => tx.personnelDocument.findUnique({ where: { id }, select: docSelect });

const typeOf = (row: Pick<DocRow, 'documentTypeId' | 'documentType'>): PersonnelType => ({
  id: row.documentTypeId,
  label: row.documentType.label,
  labelEn: english(row.documentType.labels),
  sensitivity: row.documentType.documentType?.sensitivity ?? 'NORMAL',
  validity: row.documentType.documentType?.validityDateMode ?? 'NONE',
  requiredAtOnboarding: row.documentType.documentType?.requiredAtOnboarding ?? false,
});

/** The hotel that holds a person's file: today's home hotel, else the newest home row (PF-7). */
async function holdingUnit(tx: Tx, employeeId: string, today: string): Promise<string | null> {
  const day = new Date(`${today}T00:00:00Z`);
  const rows = await tx.employeeUnit.findMany({
    where: { employeeId, isHome: true },
    orderBy: [{ effectiveFrom: 'desc' }, { id: 'desc' }],
    select: { unitId: true, effectiveFrom: true, effectiveTo: true },
  });
  const current = rows.find((row) => row.effectiveFrom <= day && (!row.effectiveTo || row.effectiveTo > day));
  return (current ?? rows[0])?.unitId ?? null;
}

interface Access {
  manage: boolean;
  self: boolean;
}

/**
 * PF-2, PF-3: may this reader see the document, and do they manage it? Null: not to be seen.
 * - Who views personnel files in the hotel (scope "all") sees it, an internal one only with
 *   `hr.personnel_file_internal_view`, a disciplinary one only with `hr.disciplinary_view` (the field rules).
 * - The person sees their own documents marked for them, a disciplinary one too when it is marked (R5).
 * - The payroll office sees the certificates it filed itself.
 */
async function accessTo(
  tx: Tx,
  ctx: AuthContext,
  row: Pick<DocRow, 'id' | 'unitId' | 'employeeId' | 'visibility' | 'source' | 'createdById' | 'removedAt' | 'documentType'>,
): Promise<Access | null> {
  // A removed document stays readable to who could read it (its history, the file service's own record of
  // the removal); the lists and the detail leave it out.
  const self = ctx.principal.employeeId === row.employeeId;
  const record = { subjectEmployeeId: row.employeeId };
  const viewAll = await can(tx, ctx, VIEW, { unitId: row.unitId, access: 'read', record });
  const viewOwn =
    self && (await can(tx, ctx, VIEW, { unitId: row.unitId, access: 'read', record: { ...record, ownerEmployeeIds: [row.employeeId] } }));
  const filedByMe = row.source === 'PAYROLL_OFFICE' && row.createdById === ctx.principal.userId;
  if (!viewAll && !viewOwn && !filedByMe) return null;
  const subject = {
    unitId: row.unitId,
    subjectEmployeeId: row.employeeId,
    entityType: 'PersonnelDocument' as const,
    entityId: row.id,
    shownToSubject: row.visibility === 'EMPLOYEE_VISIBLE',
  };
  if (!viewAll && !filedByMe && row.visibility !== 'EMPLOYEE_VISIBLE') return null;
  if (row.visibility === 'INTERNAL' && !canReveal(ctx, protectedField('hr.file.internal'), subject)) return null;
  if (row.documentType.documentType?.sensitivity === 'DISCIPLINARY' && !canReveal(ctx, protectedField('hr.file.disciplinary'), subject))
    return null;
  const disciplinary = row.documentType.documentType?.sensitivity === 'DISCIPLINARY';
  // Review 05, F-04 (decision 6): a formal warning is managed only with the warning right; being its subject
  // gives reading only, also to someone who manages personnel files.
  const manage =
    viewAll &&
    (await can(tx, ctx, MANAGE, { unitId: row.unitId, access: 'write', record })) &&
    (!disciplinary || (await can(tx, ctx, DISCIPLINARY_MANAGE, { unitId: row.unitId, access: 'write', record })));
  return { manage, self };
}

async function viewsOf(tx: Tx, ctx: AuthContext, rows: readonly DocRow[]): Promise<PersonnelDocumentView[]> {
  const seen: Array<{ row: DocRow; access: Access }> = [];
  for (const row of rows) {
    const access = await accessTo(tx, ctx, row);
    if (access && row.fileId) seen.push({ row, access });
  }
  const tiles = await tilesOn(
    tx,
    ctx,
    PERSONNEL_PLACE.recordType,
    seen.map(({ row }) => row.id),
    PERSONNEL_PLACE.purpose,
  );
  return seen.map(({ row, access }) => ({
    id: row.id,
    employeeId: row.employeeId,
    unitId: row.unitId,
    version: row.version,
    type: typeOf(row),
    visibility: row.visibility,
    source: row.source,
    officialAt: row.officialAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    file: tiles.get(row.id) ?? null,
    validUntil: row.file?.validUntil ? row.file.validUntil.toISOString().slice(0, 10) : null,
    mayManage: access.manage && !ctx.viewAs,
    mayRemoveOwn: access.self && row.source === 'EMPLOYEE' && row.officialAt === null && !ctx.viewAs,
  }));
}

/** The personnel types usable in the hotel; `disciplinary`: include the disciplinary ones. */
async function personnelTypes(tx: Tx, unitId: string, options: { disciplinary: boolean }): Promise<PersonnelType[]> {
  const rows = await tx.masterValue.findMany({
    where: { listKey: 'document-type', active: true, OR: [{ unitId: null }, { unitId }], documentType: { personnel: true } },
    orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
    select: {
      id: true,
      label: true,
      labels: true,
      documentType: { select: { sensitivity: true, validityDateMode: true, requiredAtOnboarding: true } },
    },
  });
  return rows
    .filter((row) => options.disciplinary || row.documentType?.sensitivity !== 'DISCIPLINARY')
    .map((row) => typeOf({ documentTypeId: row.id, documentType: row }));
}

/** ADM-21: the personnel file of a person the reader may see (E-1), with the documents they may see. */
export async function personnelFile(ctx: AuthContext, employeeId: string): Promise<PersonnelFile> {
  if (!isUuid(employeeId)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    await loadVisible(tx, ctx, employeeId);
    const unitId = await holdingUnit(tx, employeeId, berlinDate(ctx.now));
    if (!unitId) throw notFound();
    // Review 07, F-08 (rule X-18): the file opens by the right to view personnel files in the holding hotel,
    // as the record's tab says (`may.personnelFile`), not by the database scope: a director of another hotel
    // who also works in this one opened an (empty) file here. Found with a reader of two hotels.
    if (!(await can(tx, ctx, VIEW, { unitId, access: 'read', record: { subjectEmployeeId: employeeId } }))) throw notFound();
    const rows = await tx.personnelDocument.findMany({
      where: { employeeId, removedAt: null, fileId: { not: null } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: docSelect,
    });
    const documents = await viewsOf(tx, ctx, rows);
    const record = { subjectEmployeeId: employeeId };
    const manage = !ctx.viewAs && (await can(tx, ctx, MANAGE, { unitId, access: 'write', record }));
    const disciplinary = await can(tx, ctx, DISCIPLINARY_MANAGE, { unitId, access: 'write', record });
    const internal = canReveal(ctx, protectedField('hr.file.internal'), { unitId, subjectEmployeeId: employeeId });
    const seenIds = new Set(documents.map((doc) => doc.id));
    const hiddenInternal = manage ? rows.filter((row) => row.visibility === 'INTERNAL' && !seenIds.has(row.id)).length : 0;
    return {
      employeeId,
      documents,
      types: manage ? await personnelTypes(tx, unitId, { disciplinary }) : [],
      hiddenInternal,
      may: { add: manage, internal },
    };
  });
}

export interface NewPersonnelDocument {
  documentTypeId: string;
  /** PF-1: no default. */
  visibility: PersonnelVisibility;
}

/** The answer to a create: the document as far as it goes before its file (the dialog uploads into it next). */
export interface CreatedDocument {
  id: string;
  employeeId: string;
  type: PersonnelType;
  visibility: PersonnelVisibility;
}

async function createdOf(tx: Tx, id: string): Promise<CreatedDocument> {
  const row = await loadRow(tx, id);
  if (!row) throw notFound();
  return { id: row.id, employeeId: row.employeeId, type: typeOf(row), visibility: row.visibility };
}

/** A type of the personnel file usable in the hotel (DT-1 plus "offered in the personnel file"). */
async function personnelType(tx: Tx, unitId: string, valueId: string) {
  if (!isUuid(valueId)) throw validation('documentTypeId', 'not_in_list', 'A type of the personnel file');
  await usableType(tx, unitId, valueId, 'documentTypeId');
  const row = await tx.documentType.findUnique({ where: { valueId }, select: { personnel: true, sensitivity: true } });
  if (!row?.personnel) throw validation('documentTypeId', 'not_personnel', 'A type of the personnel file');
  return row;
}

async function insertDocument(
  tx: Tx,
  ctx: AuthContext,
  id: string,
  data: { unitId: string; employeeId: string; documentTypeId: string; visibility: PersonnelVisibility; source: PersonnelSource },
): Promise<CreatedDocument> {
  await tx.personnelDocument.create({ data: { id, ...data, createdById: ctx.principal.userId } });
  await writeAudit(tx, actorOf(ctx, data.unitId), {
    unitId: data.unitId,
    module: 'hr',
    entityType: 'PersonnelDocument',
    entityId: id,
    action: 'CREATE',
    changes: [
      { field: 'documentType', old: null, new: data.documentTypeId },
      { field: 'visibility', old: null, new: data.visibility },
      { field: 'source', old: null, new: data.source },
    ],
  });
  return createdOf(tx, id);
}

/**
 * X-19: the same id again. Our own document of this person: the same answer; another one, or one the scope
 * hides (row-level security): "not found".
 */
async function again(tx: Tx, ctx: AuthContext, id: string, employeeId: string): Promise<CreatedDocument | null> {
  const row = await loadRow(tx, id);
  if (!row) return null;
  if (row.employeeId !== employeeId || row.createdById !== ctx.principal.userId) throw notFound();
  return createdOf(tx, id);
}
const sameId = (ctx: AuthContext, id: string, employeeId: string) => (error: unknown) =>
  sameIdAgain(error, () => withScope(scopeOf(ctx), (tx) => again(tx, ctx, id, employeeId)));

/** ADM-21 "Upload": a document of a person's file, by who manages it (PF-1, PF-3). The file follows. */
export async function createPersonnelDocument(
  ctx: AuthContext,
  employeeId: string,
  id: string,
  input: NewPersonnelDocument,
): Promise<CreatedDocument> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id) || !isUuid(employeeId)) throw notFound();
  if (input.visibility !== 'EMPLOYEE_VISIBLE' && input.visibility !== 'INTERNAL')
    throw validation('visibility', 'required', 'For the person, or internal');
  return withScope(scopeOf(ctx), async (tx) => {
    await lockEmployee(tx, employeeId);
    await loadVisible(tx, ctx, employeeId);
    const unitId = await holdingUnit(tx, employeeId, berlinDate(ctx.now));
    if (!unitId) throw notFound();
    const record = { subjectEmployeeId: employeeId };
    await authorize(tx, ctx, MANAGE, { unitId, access: 'write', record });
    const known = await again(tx, ctx, id, employeeId);
    if (known) return known;
    const type = await personnelType(tx, unitId, input.documentTypeId);
    if (type.sensitivity === 'DISCIPLINARY') await authorize(tx, ctx, DISCIPLINARY_MANAGE, { unitId, access: 'write', record });
    if (input.visibility === 'INTERNAL' && !canReveal(ctx, protectedField('hr.file.internal'), { unitId, subjectEmployeeId: employeeId })) {
      throw new AppError('PERMISSION_DENIED', 403, 'An internal document needs the right to see internal documents.');
    }
    return insertDocument(tx, ctx, id, {
      unitId,
      employeeId,
      documentTypeId: input.documentTypeId,
      visibility: input.visibility,
      source: 'ADMIN',
    });
  }).catch(sameId(ctx, id, employeeId));
}

/** EMP-21 "Upload": a document of one's own file (PF-4): visible to the person, removable until official. */
export async function createOwnDocument(ctx: AuthContext, id: string, input: { documentTypeId: string }): Promise<CreatedDocument> {
  if (ctx.viewAs) throw readOnly();
  const employeeId = ctx.principal.employeeId;
  if (!isUuid(id) || !employeeId) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    await lockEmployee(tx, employeeId);
    // Review 08, F-20: a deactivated record takes no change of the person's own, as `forOwnChange` refuses the rest.
    const record = await tx.employee.findUnique({ where: { id: employeeId }, select: { lifecycleStatus: true } });
    if (record?.lifecycleStatus === 'DEACTIVATED') throw invalidState('This record is no longer active.');
    const unitId = await holdingUnit(tx, employeeId, berlinDate(ctx.now));
    if (!unitId) throw notFound();
    await authorize(tx, ctx, UPLOAD_OWN, {
      unitId,
      access: 'write',
      record: { subjectEmployeeId: employeeId, ownerEmployeeIds: [employeeId] },
    });
    const known = await again(tx, ctx, id, employeeId);
    if (known) return known;
    const type = await personnelType(tx, unitId, input.documentTypeId);
    if (type.sensitivity === 'DISCIPLINARY') throw validation('documentTypeId', 'not_personnel', 'A type of the personnel file');
    return insertDocument(tx, ctx, id, {
      unitId,
      employeeId,
      documentTypeId: input.documentTypeId,
      visibility: 'EMPLOYEE_VISIBLE',
      source: 'EMPLOYEE',
    });
  }).catch(sameId(ctx, id, employeeId));
}

/**
 * PF-5: the payroll office files a certificate in a person's file (`payroll.documents_upload` in the hotel
 * that holds it): the type "Bescheinigung vom Lohnbüro", visible to the person. Who manages the file is told
 * once the file is there (`onPersonnelFileLinked`).
 */
export async function fileCertificate(ctx: AuthContext, employeeId: string, id: string): Promise<CreatedDocument> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id) || !isUuid(employeeId)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    await lockEmployee(tx, employeeId);
    const unitId = await holdingUnit(tx, employeeId, berlinDate(ctx.now));
    if (!unitId) throw notFound();
    await authorize(tx, ctx, PAYROLL_UPLOAD, { unitId, access: 'write' });
    const known = await again(tx, ctx, id, employeeId);
    if (known) return known;
    const value = await tx.masterValue.findFirst({
      where: { listKey: 'document-type', unitId: null, code: PAYROLL_CERTIFICATE_TYPE },
      select: { id: true },
    });
    if (!value) throw new AppError('INVALID_STATE', 409, 'The type for certificates of the payroll office is missing.');
    await personnelType(tx, unitId, value.id);
    return insertDocument(tx, ctx, id, {
      unitId,
      employeeId,
      documentTypeId: value.id,
      visibility: 'EMPLOYEE_VISIBLE',
      source: 'PAYROLL_OFFICE',
    });
  }).catch(sameId(ctx, id, employeeId));
}

export interface PersonnelDocumentChange {
  version: number;
  documentTypeId?: string;
  visibility?: PersonnelVisibility;
  /** Mark the document official (PF-4); it cannot be taken back. */
  official?: true;
}

/** ADM-21: type, visibility, "official", by who manages the file. Any change makes the person's upload official (PF-4). */
export async function updatePersonnelDocument(
  ctx: AuthContext,
  id: string,
  change: PersonnelDocumentChange,
): Promise<PersonnelDocumentView> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const first = await loadRow(tx, id);
    if (!first) throw notFound();
    await lockEmployee(tx, first.employeeId);
    await tx.$queryRaw`SELECT 1 AS locked FROM personnel_documents WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await loadRow(tx, id);
    const access = row && (await accessTo(tx, ctx, row));
    if (!row || !access || row.removedAt) throw notFound();
    const record = { subjectEmployeeId: row.employeeId };
    await authorize(tx, ctx, MANAGE, { unitId: row.unitId, access: 'write', record });
    // F-04: any change to a warning needs the warning right.
    if (row.documentType.documentType?.sensitivity === 'DISCIPLINARY')
      await authorize(tx, ctx, DISCIPLINARY_MANAGE, { unitId: row.unitId, access: 'write', record });
    if (row.version !== change.version) throw versionConflict();
    const data: { documentTypeId?: string; visibility?: PersonnelVisibility } = {};
    const changes: Array<{ field: string; old: unknown; new: unknown }> = [];
    if (change.documentTypeId && change.documentTypeId !== row.documentTypeId) {
      const type = await personnelType(tx, row.unitId, change.documentTypeId);
      const wasDisciplinary = row.documentType.documentType?.sensitivity === 'DISCIPLINARY';
      if (type.sensitivity === 'DISCIPLINARY' || wasDisciplinary)
        await authorize(tx, ctx, DISCIPLINARY_MANAGE, { unitId: row.unitId, access: 'write', record });
      data.documentTypeId = change.documentTypeId;
      changes.push({ field: 'documentType', old: row.documentTypeId, new: change.documentTypeId });
    }
    if (change.visibility && change.visibility !== row.visibility) {
      if (change.visibility !== 'EMPLOYEE_VISIBLE' && change.visibility !== 'INTERNAL')
        throw validation('visibility', 'required', 'For the person, or internal');
      const subject = { unitId: row.unitId, subjectEmployeeId: row.employeeId };
      if (!canReveal(ctx, protectedField('hr.file.internal'), subject)) {
        throw new AppError('PERMISSION_DENIED', 403, 'Changing to or from internal needs the right to see internal documents.');
      }
      data.visibility = change.visibility;
      changes.push({ field: 'visibility', old: row.visibility, new: change.visibility });
    }
    const makeOfficial = row.officialAt === null && (change.official === true || (row.source === 'EMPLOYEE' && changes.length > 0));
    if (changes.length === 0 && !makeOfficial) return (await viewsOf(tx, ctx, [row]))[0] as PersonnelDocumentView;
    await tx.personnelDocument.update({
      where: { id },
      data: { ...data, ...(makeOfficial ? { officialAt: ctx.now, officialById: ctx.principal.userId } : {}), version: { increment: 1 } },
    });
    if (data.documentTypeId && row.fileId) {
      // The file carries the document's type, so its validity rule and retention follow it (DT-1, RT-7).
      await tx.file.update({ where: { id: row.fileId }, data: { documentTypeId: data.documentTypeId } });
    }
    if (data.visibility && row.fileId) {
      // F-18: a document no longer marked for the person closes its open "read and understood" requests to
      // them; its validity reminders are planned again for whom it is shown to now.
      if (data.visibility !== 'EMPLOYEE_VISIBLE') {
        const person = await tx.user.findMany({ where: { employeeId: row.employeeId }, select: { id: true } });
        await cancelForFile(
          tx,
          row.fileId,
          'no longer shown to the person',
          ctx.now,
          undefined,
          person.map((user) => user.id),
        );
      }
      await planFileReminders(tx, row.fileId, ctx.now);
    }
    if (makeOfficial) changes.push({ field: 'official', old: null, new: ctx.now.toISOString() });
    await writeAudit(tx, actorOf(ctx, row.unitId), {
      unitId: row.unitId,
      module: 'hr',
      entityType: 'PersonnelDocument',
      entityId: id,
      action: 'UPDATE',
      changes,
    });
    const after = await loadRow(tx, id);
    const view = after ? (await viewsOf(tx, ctx, [after]))[0] : undefined;
    if (!view) throw notFound();
    return view;
  });
}

/**
 * EMP-22, ADM-21: one document, before its viewer opens. An internal or disciplinary document opened by
 * someone other than the person is written to the access log (PF-3); a download is logged by the file service.
 */
export async function personnelDocument(
  ctx: AuthContext,
  id: string,
  /** F-34: the history asks for a removed document too; who could read it still reads its history. */
  options: { evenRemoved?: boolean } = {},
): Promise<PersonnelDocumentView> {
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const row = await loadRow(tx, id);
    const view = row && (!row.removedAt || options.evenRemoved) ? (await viewsOf(tx, ctx, [row]))[0] : undefined;
    if (!row || !view) throw notFound();
    const sensitive =
      row.visibility === 'INTERNAL' ? 'hr.file.internal' : view.type.sensitivity === 'DISCIPLINARY' ? 'hr.file.disciplinary' : null;
    if (sensitive && ctx.principal.employeeId !== row.employeeId) {
      await recordSensitiveAccess(tx, {
        unitId: row.unitId,
        userId: ctx.viewAs?.adminUserId ?? ctx.principal.userId,
        ...(ctx.viewAs ? { viewAsSessionId: ctx.viewAs.viewAsSessionId } : {}),
        accessType: 'VIEW_FIELD',
        fieldKey: sensitive,
        subjectEmployeeId: row.employeeId,
        entityType: 'PersonnelDocument',
        entityId: id,
      });
    }
    return view;
  });
}

export interface MyDocuments {
  documents: PersonnelDocumentView[];
  /** The types the person may upload themselves (not disciplinary); empty without the right. */
  types: PersonnelType[];
}

/** EMP-21: the person's documents marked for them and their own uploads (PF-2, PF-4). */
export async function myDocuments(ctx: AuthContext): Promise<MyDocuments> {
  const employeeId = ctx.principal.employeeId;
  if (!employeeId) return { documents: [], types: [] };
  return withScope(scopeOf(ctx), async (tx) => {
    const rows = await tx.personnelDocument.findMany({
      where: { employeeId, removedAt: null, fileId: { not: null }, visibility: 'EMPLOYEE_VISIBLE' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: docSelect,
    });
    // Only what is marked for the person, even for a reader who could see more through their rights.
    const documents = (await viewsOf(tx, ctx, rows)).map((doc) => ({ ...doc, mayManage: false }));
    const unitId = await holdingUnit(tx, employeeId, berlinDate(ctx.now));
    const mayUpload =
      unitId !== null &&
      !ctx.viewAs &&
      (await can(tx, ctx, UPLOAD_OWN, {
        unitId,
        access: 'write',
        record: { subjectEmployeeId: employeeId, ownerEmployeeIds: [employeeId] },
      }));
    return { documents, types: mayUpload && unitId ? await personnelTypes(tx, unitId, { disciplinary: false }) : [] };
  });
}

// ── The file place `PersonnelDocument/file` (platform/files/places.ts) ──────

/** The check of every way to the file of a personnel document (FL-1 with PF-2, PF-3). */
/**
 * Review 05, F-17: may the reader open this personnel document (PF-2, PF-3)? The audit search and the
 * history ask it for every entry about a personnel document and leave out the others. Answers only yes or no.
 */
/**
 * Review 05, F-34: opening an internal or disciplinary document is written to the access log on every way
 * in: the document (`personnelDocument`), the file viewer and its history. The person's own documents are not.
 */
export async function logPersonnelDocumentOpen(tx: Tx, ctx: AuthContext, id: string): Promise<void> {
  const row = await loadRow(tx, id);
  if (!row || ctx.principal.employeeId === row.employeeId) return;
  const sensitive =
    row.visibility === 'INTERNAL'
      ? 'hr.file.internal'
      : row.documentType.documentType?.sensitivity === 'DISCIPLINARY'
        ? 'hr.file.disciplinary'
        : null;
  if (!sensitive) return;
  await recordSensitiveAccess(tx, {
    unitId: row.unitId,
    userId: ctx.viewAs?.adminUserId ?? ctx.principal.userId,
    ...(ctx.viewAs ? { viewAsSessionId: ctx.viewAs.viewAsSessionId } : {}),
    accessType: 'VIEW_FIELD',
    fieldKey: sensitive,
    subjectEmployeeId: row.employeeId,
    entityType: 'PersonnelDocument',
    entityId: id,
  });
}

/**
 * F-34: a document whose file never arrived is removed a day after it was made (by the hourly clean-up of
 * uploads); it was never seen by anyone but who made it.
 */
export async function removeDocumentsWithoutFile(tx: Tx, now: Date): Promise<number> {
  const stale = await tx.personnelDocument.findMany({
    where: { fileId: null, removedAt: null, createdAt: { lt: new Date(now.getTime() - 86_400_000) } },
    select: { id: true, unitId: true },
    take: 500,
  });
  for (const row of stale) {
    const changed = await tx.personnelDocument.updateMany({
      where: { id: row.id, fileId: null, removedAt: null },
      data: { removedAt: now, removedById: SYSTEM_USER_ID, version: { increment: 1 } },
    });
    if (changed.count === 0) continue;
    await writeAudit(tx, SYSTEM_ACTOR, {
      unitId: row.unitId,
      module: 'hr',
      entityType: 'PersonnelDocument',
      entityId: row.id,
      action: 'STATUS_CHANGE',
      changes: [{ field: 'removed', old: null, new: now.toISOString() }],
      reason: 'no file arrived',
    });
  }
  return stale.length;
}

export async function readsPersonnelDocument(tx: Tx, ctx: AuthContext, id: string): Promise<boolean> {
  const row = await loadRow(tx, id);
  return Boolean(row && (await accessTo(tx, ctx, row)));
}

/**
 * Review 06, F-05: the personnel documents of the reader's hotels (row-level security) that the reader may
 * not open, with the files they hold or held. The audit search and its export leave out every entry about
 * them, so the count says what the list shows.
 */
export async function personnelRecordsHiddenFrom(tx: Tx, ctx: AuthContext): Promise<string[]> {
  const rows = await tx.personnelDocument.findMany({ select: docSelect });
  const hidden: string[] = [];
  for (const row of rows) if (!(await accessTo(tx, ctx, row))) hidden.push(row.id);
  if (hidden.length === 0) return hidden;
  const files = await tx.fileLink.findMany({
    where: { entityType: 'PersonnelDocument', entityId: { in: hidden } },
    select: { fileId: true },
  });
  return [...new Set([...hidden, ...files.map((f) => f.fileId)])];
}

export async function personnelDocumentForFiles(tx: Tx, ctx: AuthContext, id: string): Promise<PlaceRecord> {
  const row = await loadRow(tx, id);
  const access = row && (await accessTo(tx, ctx, row));
  if (!row || !access) throw notFound();
  const name = `${row.employee.firstName} ${row.employee.lastName}`;
  const ownUpload = access.self && row.source === 'EMPLOYEE';
  return {
    unitId: row.unitId,
    label: `${row.documentType.label} · ${name}`,
    href: access.self && !access.manage ? '/documents' : `/admin/employees/${row.employeeId}?tab=file`,
    // The first file by who made the document; new versions by who manages the file; none once removed.
    open: !row.removedAt && (row.fileId === null ? row.createdById === ctx.principal.userId : access.manage),
    // PF-4: removed by who manages the file, or by the person while their own upload is not official.
    manage: access.manage || (ownUpload && row.officialAt === null),
    fixed: !access.manage && !(ownUpload && row.officialAt === null),
  };
}

/** The file came onto the document: it is the document's file now, with the document's type (PF-5: told). */
export async function onPersonnelFileLinked(tx: Tx, by: FileActor, id: string, fileId: string): Promise<void> {
  const row = await loadRow(tx, id);
  if (!row || row.fileId) return;
  await tx.personnelDocument.update({ where: { id }, data: { fileId } });
  await tx.file.update({ where: { id: fileId }, data: { documentTypeId: row.documentTypeId, retentionCategoryKey: 'personnel-file' } });
  if (row.source === 'PAYROLL_OFFICE') {
    await notify(tx, {
      event: 'hr.personnel.certificate',
      recordType: 'Employee',
      recordId: row.employeeId,
      unitId: row.unitId,
      recipients: { holders: { right: MANAGE, unitId: row.unitId } },
      actorUserId: by.userId,
      params: { name: `${row.employee.firstName} ${row.employee.lastName}` },
      dedupeKey: `hr.personnel.certificate:${id}`,
    });
  }
}

/** The file left the document (removed by a person, or a virus): the document is removed with it; the history keeps it. */
export async function onPersonnelFileUnlinked(tx: Tx, by: FileActor, id: string, fileId: string): Promise<void> {
  const row = await loadRow(tx, id);
  if (!row || row.fileId !== fileId || row.removedAt) return;
  await tx.personnelDocument.update({ where: { id }, data: { removedAt: new Date(), removedById: by.userId, version: { increment: 1 } } });
  await writeAudit(tx, by.actor, {
    unitId: row.unitId,
    module: 'hr',
    entityType: 'PersonnelDocument',
    entityId: id,
    action: 'UPDATE',
    changes: [{ field: 'removed', old: null, new: true }],
  });
}
