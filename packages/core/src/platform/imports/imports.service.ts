// Data import (slice 2g part 3; ADM-80; PLAT-76; rules IM-1 to IM-7, decisions D-8, D-9). A CSV file is
// uploaded with its type, a source note and (where the type needs one) an effective date; the whole file
// is checked first (readable, the template's columns, not too many rows, not too large) and refused as a
// whole otherwise. Every row is then checked in the background (`imports.validate`), nothing written: the
// preview. "Import valid rows" writes them in the background (`imports.execute`), each as the target's own
// "create" does, with the job on what it made; error rows are skipped. Rows and the file are removed after
// `imports.keepDays` (`imports.expire`); the job, its counts and what it made stay.
//
// The first type is central list values (`list-values`); employees (step 3) and starting balances (step
// 7) add theirs in `TYPES` below.
import type { Prisma } from '../../generated/prisma/client';
import { systemScope, withScope, type Tx } from '../../db/scope';
import { writeAudit } from '../audit/audit.service';
import { isCalendarDay } from '../dates';
import { AppError } from '../errors';
import { sameIdAgain } from '../same-id';
import { fileStorage } from '../files/storage';
import { newId } from '../ids';
import { enqueue, QUEUES } from '../jobs';
import { isUuid, pageRequest, pageWithin } from '../lists';
import { logger } from '../logger';
import { createMasterValue } from '../masterdata/masterdata.service';
import { masterList } from '../masterdata/lists';
import { authorize } from '../rights/engine/authorize';
import { actorOf, buildAuthContext, scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';
import { IMPORT_SETTINGS } from '../settings/catalogue';
import { getSetting } from '../settings/settings.service';
import { CsvError, readCsv, writeCsv } from './csv';

const RIGHT = 'admin.data_import';
const BATCH = 200;

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);
const fileInvalid = (code: 'unreadable' | 'empty' | 'columns' | 'too_many_rows' | 'too_large', message: string) =>
  new AppError('IMPORT_FILE_INVALID', 422, 'This file cannot be imported.', [{ field: 'file', code, message }]);
const conflict = () => new AppError('VERSION_CONFLICT', 409, 'Someone else changed this in the meantime. Please reload.');
const fold = (text: string) => text.trim().toLowerCase();

export interface RowProblem {
  field: string;
  code: string;
}

type Parsed = Record<string, unknown>;

interface ImportTypeDef {
  /** The template's columns, in order; the first ones are required in the header. */
  columns: readonly string[];
  required: readonly string[];
  /** §24.1: starting balances need an effective date; list values do not. */
  needsEffectiveDate: boolean;
  /** The target's right, checked besides `admin.data_import`. */
  targetRight: string;
  example: (options: Record<string, string>) => string[];
  options: (input: Record<string, unknown>) => Record<string, string>;
  /** Checks every row against the file and what exists; nothing written. */
  check: (
    tx: Tx,
    options: Record<string, string>,
    rows: Record<string, string>[],
  ) => Promise<{ parsed: Parsed | null; problems: RowProblem[] }[]>;
  /** Writes one valid row; returns what it made. */
  write: (ctx: AuthContext, options: Record<string, string>, rowId: string, parsed: Parsed) => Promise<{ type: string; id: string }>;
}

const LIST_VALUES: ImportTypeDef = {
  columns: ['label', 'label_en', 'synonyms'],
  required: ['label'],
  needsEffectiveDate: false,
  targetRight: 'admin.master_data_central',
  example: () => ['Empfangsleitung', 'Head of reception', 'Rezeptionsleitung, Front Office Lead'],
  options: (input) => {
    const list = masterList(String(input.listKey ?? ''));
    if (!list || list.storage !== 'GENERIC') throw invalid('listKey', 'invalid', 'A list of the portal');
    return { listKey: list.key };
  },
  // IM-8 (review 04, F-26): the check says "valid" only for what the import will write. It follows the name
  // rules of a central value (`assertNamesFree` in master data): its name and synonyms may not repeat a
  // central name, English name or synonym; none of its names may repeat a name of a hotel's own value in
  // use; an English name alone may repeat another English name or synonym, not a name. The rows of the
  // file count as written in their order, so a later row is checked against the earlier ones.
  check: async (tx, options, rows) => {
    const existing = await tx.masterValue.findMany({
      where: { listKey: options.listKey, OR: [{ unitId: null }, { unitId: { not: null }, active: true }] },
      select: { unitId: true, label: true, labels: true, synonyms: true },
    });
    const centralLabels = new Set<string>();
    const centralOther = new Set<string>();
    const localNames = new Set<string>();
    for (const value of existing) {
      const en = (value.labels as { en?: string } | null)?.en;
      if (value.unitId) {
        localNames.add(fold(value.label));
        if (en) localNames.add(fold(en));
        continue;
      }
      centralLabels.add(fold(value.label));
      if (en) centralOther.add(fold(en));
      for (const synonym of value.synonyms) centralOther.add(fold(synonym));
    }
    /** The names of the rows above that are valid: their labels, and their English names and synonyms. */
    const fileLabels = new Set<string>();
    const fileOther = new Set<string>();
    return rows.map((row) => {
      const problems: RowProblem[] = [];
      const label = (row.label ?? '').trim();
      const labelEn = (row.label_en ?? '').trim();
      const synonyms = (row.synonyms ?? '')
        .split(/[,|]/)
        .map((entry) => entry.trim())
        .filter(Boolean);
      /** A name or synonym: free of every central name; `labelOnly` for an English name, which may repeat an English name or synonym. */
      const clash = (text: string, labelOnly = false): RowProblem['code'] | null => {
        const name = fold(text);
        if (centralLabels.has(name) || (!labelOnly && centralOther.has(name))) return 'exists';
        if (localNames.has(name)) return 'local';
        if (fileLabels.has(name) || (!labelOnly && fileOther.has(name))) return 'twice';
        return null;
      };
      if (!label) problems.push({ field: 'label', code: 'required' });
      else if (label.length > 120) problems.push({ field: 'label', code: 'too_long' });
      else {
        const found = clash(label);
        if (found) problems.push({ field: 'label', code: found });
      }
      if (labelEn.length > 120) problems.push({ field: 'label_en', code: 'too_long' });
      else if (labelEn && fold(labelEn) !== fold(label)) {
        const found = clash(labelEn, true);
        if (found) problems.push({ field: 'label_en', code: found });
      }
      if (synonyms.some((synonym) => synonym.length > 120)) problems.push({ field: 'synonyms', code: 'too_long' });
      else {
        const found = synonyms
          .filter((synonym) => fold(synonym) !== fold(label))
          .map((synonym) => clash(synonym))
          .find(Boolean);
        if (found) problems.push({ field: 'synonyms', code: found });
      }
      if (problems.length === 0) {
        fileLabels.add(fold(label));
        if (labelEn) fileOther.add(fold(labelEn));
        for (const synonym of synonyms) fileOther.add(fold(synonym));
      }
      return { parsed: problems.length ? null : { label, labelEn: labelEn || null, synonyms }, problems };
    });
  },
  write: async (ctx, options, rowId, parsed) => {
    const value = await createMasterValue(ctx, rowId, {
      listKey: options.listKey as string,
      label: parsed.label as string,
      labelEn: (parsed.labelEn as string | null) ?? undefined,
      synonyms: parsed.synonyms as string[],
    });
    return { type: 'MasterValue', id: value.id };
  },
};

export const IMPORT_TYPES = { 'list-values': LIST_VALUES } as const;
export type ImportType = keyof typeof IMPORT_TYPES;
const typeOf = (key: string): ImportTypeDef => {
  const type = (IMPORT_TYPES as Record<string, ImportTypeDef>)[key];
  if (!type) throw invalid('type', 'invalid', 'A type of import');
  return type;
};

export interface ImportJobView {
  id: string;
  type: string;
  options: Record<string, string>;
  unit: { id: string; shortName: string } | null;
  effectiveDate: string | null;
  sourceNote: string;
  fileName: string;
  sizeBytes: number;
  state: 'UPLOADED' | 'VALIDATING' | 'VALIDATED' | 'IMPORTING' | 'IMPORTED' | 'FAILED' | 'CANCELLED';
  counts: { rows: number; valid: number; errors: number; skipped: number; imported: number };
  error: string | null;
  createdBy: string;
  createdAt: string;
  validatedAt: string | null;
  importedAt: string | null;
  /** IM-7: the rows are gone after the keep days; the counts stay. */
  rowsRemoved: boolean;
  version: number;
}

export interface ImportRowView {
  rowNo: number;
  raw: Record<string, string>;
  state: 'VALID' | 'ERROR' | 'SKIPPED' | 'IMPORTED';
  problems: RowProblem[];
  target: { type: string; id: string } | null;
}

const include = { createdBy: { select: { displayName: true } }, unit: { select: { id: true, shortName: true } } } as const;
type JobRow = Prisma.ImportJobGetPayload<{ include: typeof include }>;

function viewOf(row: JobRow): ImportJobView {
  return {
    id: row.id,
    type: row.importType,
    options: row.options as Record<string, string>,
    unit: row.unit,
    effectiveDate: row.effectiveDate ? row.effectiveDate.toISOString().slice(0, 10) : null,
    sourceNote: row.sourceNote,
    fileName: row.fileName,
    sizeBytes: row.sizeBytes,
    state: row.state,
    counts: { rows: row.rowCount, valid: row.validCount, errors: row.errorCount, skipped: row.skippedCount, imported: row.importedCount },
    error: row.error,
    createdBy: row.createdBy.displayName,
    createdAt: row.createdAt.toISOString(),
    validatedAt: row.validatedAt?.toISOString() ?? null,
    importedAt: row.importedAt?.toISOString() ?? null,
    rowsRemoved: row.rowsRemovedAt !== null,
    version: row.version,
  };
}

/** IM-1: the import right and the target's. Central types for now: no hotel. */
async function allowed(tx: Tx, ctx: AuthContext, type: ImportTypeDef, access: 'read' | 'write'): Promise<void> {
  await authorize(tx, ctx, RIGHT, { unitId: 'ANY', access });
  await authorize(tx, ctx, type.targetRight, { unitId: null, access });
}

export interface StartImportInput {
  type: string;
  options?: Record<string, unknown>;
  effectiveDate?: string | null;
  sourceNote: string;
  fileName: string;
  bytes: Uint8Array;
}

/** IM-2, IM-3: the file checked as a whole, kept, and its rows checked in the background. Answers the job (202). */
export async function startImport(ctx: AuthContext, id: string, input: StartImportInput): Promise<ImportJobView> {
  if (ctx.viewAs) throw new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
  if (!isUuid(id)) throw notFound();
  const type = typeOf(input.type);
  const options = type.options(input.options ?? {});
  const sourceNote = input.sourceNote.trim();
  if (!sourceNote || sourceNote.length > 300) throw invalid('sourceNote', 'length', '1 to 300 characters');
  const effectiveDate = input.effectiveDate || null;
  if (type.needsEffectiveDate && !effectiveDate) throw invalid('effectiveDate', 'required', 'An effective date');
  if (effectiveDate && !isCalendarDay(effectiveDate)) throw invalid('effectiveDate', 'invalid', 'A day');
  const fileName = (input.fileName.trim() || 'import.csv').slice(0, 200);
  return withScope(scopeOf(ctx), async (tx) => {
    await allowed(tx, ctx, type, 'write');
    const again = await tx.importJob.findUnique({ where: { id }, include });
    if (again) return viewOf(again);
    const maxBytes = await getSetting(tx, IMPORT_SETTINGS.maxBytes);
    if (input.bytes.length > maxBytes) throw fileInvalid('too_large', String(maxBytes));
    let table;
    try {
      table = readCsv(input.bytes);
    } catch (error) {
      if (error instanceof CsvError) throw fileInvalid(error.reason, error.reason);
      throw error;
    }
    const missing = type.required.filter((column) => !table.header.includes(column));
    if (missing.length > 0) throw fileInvalid('columns', missing.join(', '));
    const maxRows = await getSetting(tx, IMPORT_SETTINGS.maxRows);
    if (table.rows.length > maxRows) throw fileInvalid('too_many_rows', String(maxRows));
    if (table.rows.length === 0) throw fileInvalid('empty', 'no rows');
    const storageKey = `imports/${id}/${fileName.replace(/[^\w.-]+/g, '_')}`;
    await fileStorage().put(storageKey, Buffer.from(input.bytes));
    const row = await tx.importJob.create({
      data: {
        id,
        unitId: null,
        importType: input.type,
        options,
        effectiveDate: effectiveDate ? new Date(`${effectiveDate}T00:00:00Z`) : null,
        sourceNote,
        fileName,
        sizeBytes: input.bytes.length,
        storageKey,
        rowCount: table.rows.length,
        createdById: ctx.principal.userId,
      },
      include,
    });
    await enqueue(tx, QUEUES.importsValidate, { jobId: id });
    await writeAudit(tx, actorOf(ctx), {
      unitId: null,
      module: 'admin',
      entityType: 'ImportJob',
      entityId: id,
      action: 'CREATE',
      changes: [
        { field: 'kind', old: null, new: input.type },
        { field: 'fileName', old: null, new: fileName },
        { field: 'sourceNote', old: null, new: sourceNote },
        { field: 'rows', old: null, new: table.rows.length },
      ],
    });
    return viewOf(row);
  }).catch((error: unknown) =>
    // X-19: the same file sent twice at once: the second answer is the job the first one made.
    sameIdAgain(error, () =>
      withScope(scopeOf(ctx), async (tx) => {
        const row = await tx.importJob.findUnique({ where: { id }, include });
        return row ? viewOf(row) : null;
      }),
    ),
  );
}

/** The rows of the file as column → value, by the header. */
function recordsOf(header: string[], rows: string[][]): Record<string, string>[] {
  return rows.map((cells) => Object.fromEntries(header.map((name, index) => [name, (cells[index] ?? '').trim()])));
}

/** IM-3: the job `imports.validate`. Every row gets its state and messages; nothing else is written. */
export async function validateImport({ jobId }: { jobId: string }): Promise<{ rows: number; errors: number }> {
  const job = await withScope(systemScope('imports: validate'), async (tx) => {
    const found = await tx.importJob.findUnique({ where: { id: jobId } });
    if (!found || found.state !== 'UPLOADED') return null;
    await tx.importJob.update({ where: { id: jobId }, data: { state: 'VALIDATING' } });
    return found;
  });
  if (!job) return { rows: 0, errors: 0 };
  try {
    const type = typeOf(job.importType);
    const table = readCsv(new Uint8Array(await fileStorage().get(job.storageKey as string)));
    const records = recordsOf(table.header, table.rows);
    return await withScope(systemScope('imports: validate'), async (tx) => {
      const results = await type.check(tx, job.options as Record<string, string>, records);
      let errors = 0;
      for (let start = 0; start < records.length; start += BATCH) {
        await tx.importRow.createMany({
          data: records.slice(start, start + BATCH).map((raw, offset) => {
            const result = results[start + offset] as { parsed: Parsed | null; problems: RowProblem[] };
            if (result.problems.length > 0) errors += 1;
            return {
              id: newId(),
              importJobId: jobId,
              unitId: job.unitId,
              // Row 1 is the header, as a spreadsheet counts.
              rowNo: start + offset + 2,
              raw,
              parsed: (result.parsed ?? undefined) as Prisma.InputJsonValue | undefined,
              state: result.problems.length > 0 ? ('ERROR' as const) : ('VALID' as const),
              errors: result.problems as unknown as Prisma.InputJsonValue,
            };
          }),
          skipDuplicates: true,
        });
      }
      const fresh = await tx.importJob.findUniqueOrThrow({ where: { id: jobId }, select: { state: true } });
      if (fresh.state === 'VALIDATING')
        await tx.importJob.update({
          where: { id: jobId },
          data: {
            state: 'VALIDATED',
            validCount: records.length - errors,
            errorCount: errors,
            validatedAt: new Date(),
            version: { increment: 1 },
          },
        });
      return { rows: records.length, errors };
    });
  } catch (error) {
    logger.warn({ jobId, err: error }, 'import check failed');
    await withScope(systemScope('imports: validate'), (tx) =>
      tx.importJob.update({
        where: { id: jobId },
        data: { state: 'FAILED', error: error instanceof AppError ? error.code : 'INTERNAL_ERROR' },
      }),
    );
    return { rows: 0, errors: 0 };
  }
}

/** IM-5: "Import valid rows" after the preview. Answers the job (202); the same again does nothing new. */
export async function executeImport(ctx: AuthContext, id: string, version: number): Promise<ImportJobView> {
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM import_jobs WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.importJob.findUnique({ where: { id }, include });
    if (!row) throw notFound();
    await allowed(tx, ctx, typeOf(row.importType), 'write');
    if (row.state === 'IMPORTING' || row.state === 'IMPORTED') return viewOf(row);
    if (row.version !== version) throw conflict();
    if (row.state !== 'VALIDATED') throw new AppError('INVALID_STATE', 409, 'Only a checked import can be imported.');
    if (row.validCount === 0) throw new AppError('INVALID_STATE', 409, 'This import has no valid rows.');
    const next = await tx.importJob.update({ where: { id }, data: { state: 'IMPORTING', version: { increment: 1 } }, include });
    // IM-8 (review 04, F-26): the import runs as the person who pressed "Import" (the file may have been
    // uploaded by someone else), and the import's history names them.
    await writeAudit(tx, actorOf(ctx), {
      unitId: row.unitId,
      module: 'admin',
      entityType: 'ImportJob',
      entityId: id,
      action: 'STATUS_CHANGE',
      changes: [{ field: 'state', old: 'VALIDATED', new: 'IMPORTING' }],
    });
    await enqueue(tx, QUEUES.importsExecute, { jobId: id, userId: ctx.principal.userId });
    return viewOf(next);
  });
}

/** IM-5, IM-8: the job `imports.execute`, with the rights of who pressed "Import", rebuilt when it runs. */
export async function runImport({ jobId, userId }: { jobId: string; userId?: string }): Promise<{ imported: number; skipped: number }> {
  const job = await withScope(systemScope('imports: execute'), (tx) => tx.importJob.findUnique({ where: { id: jobId } }));
  if (!job || job.state !== 'IMPORTING') return { imported: 0, skipped: 0 };
  const type = typeOf(job.importType);
  const options = job.options as Record<string, string>;
  let imported = 0;
  try {
    // Who pressed "Import"; a job queued before this was noted runs as who uploaded the file.
    const ctx = await buildAuthContext(userId ?? job.createdById);
    await withScope(scopeOf(ctx), (tx) => allowed(tx, ctx, type, 'write'));
    for (;;) {
      const rows = await withScope(systemScope('imports: execute'), (tx) =>
        tx.importRow.findMany({ where: { importJobId: jobId, state: 'VALID' }, orderBy: { rowNo: 'asc' }, take: BATCH }),
      );
      if (rows.length === 0) break;
      for (const row of rows) {
        // The row's own id is the record's id: a second run writes nothing twice.
        let result: { state: 'IMPORTED' | 'ERROR'; target?: { type: string; id: string }; problem?: RowProblem };
        try {
          result = { state: 'IMPORTED', target: await type.write(ctx, options, row.id, row.parsed as Parsed) };
        } catch (error) {
          if (!(error instanceof AppError)) throw error;
          result = { state: 'ERROR', problem: { field: error.details[0]?.field ?? 'row', code: error.code } };
        }
        await withScope(systemScope('imports: execute'), async (tx) => {
          await tx.importRow.update({
            where: { id: row.id },
            data: {
              state: result.state,
              targetEntityType: result.target?.type ?? null,
              targetEntityId: result.target?.id ?? null,
              ...(result.problem ? { errors: [result.problem] as unknown as Prisma.InputJsonValue } : {}),
            },
          });
          if (result.target?.type === 'MasterValue')
            await tx.masterValue.update({ where: { id: result.target.id }, data: { importJobId: jobId } });
        });
        if (result.state === 'IMPORTED') imported += 1;
      }
    }
    return await withScope(systemScope('imports: execute'), async (tx) => {
      // Error rows are skipped (IM-5): they stay in the log with their messages.
      const skipped = await tx.importRow.count({ where: { importJobId: jobId, state: 'ERROR' } });
      const total = await tx.importRow.count({ where: { importJobId: jobId, state: 'IMPORTED' } });
      await tx.importJob.update({
        where: { id: jobId },
        data: { state: 'IMPORTED', importedCount: total, skippedCount: skipped, importedAt: new Date(), version: { increment: 1 } },
      });
      await writeAudit(tx, actorOf(ctx), {
        unitId: job.unitId,
        module: 'admin',
        entityType: 'ImportJob',
        entityId: jobId,
        action: 'STATUS_CHANGE',
        changes: [
          { field: 'state', old: 'IMPORTING', new: 'IMPORTED' },
          { field: 'rows', old: null, new: total },
        ],
      });
      return { imported, skipped };
    });
  } catch (error) {
    logger.warn({ jobId, err: error }, 'import failed');
    await withScope(systemScope('imports: execute'), (tx) =>
      tx.importJob.update({
        where: { id: jobId },
        data: { state: 'FAILED', error: error instanceof AppError ? error.code : 'INTERNAL_ERROR', importedCount: imported },
      }),
    );
    return { imported, skipped: 0 };
  }
}

/** IM-6: an uploaded or checked import is cancelled; nothing was written. */
export async function cancelImport(ctx: AuthContext, id: string, version: number): Promise<ImportJobView> {
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM import_jobs WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.importJob.findUnique({ where: { id }, include });
    if (!row) throw notFound();
    await allowed(tx, ctx, typeOf(row.importType), 'write');
    if (row.version !== version) throw conflict();
    if (row.state !== 'UPLOADED' && row.state !== 'VALIDATED')
      throw new AppError('INVALID_STATE', 409, 'Only an import not yet written can be cancelled.');
    return viewOf(await tx.importJob.update({ where: { id }, data: { state: 'CANCELLED', version: { increment: 1 } }, include }));
  });
}

/** ADM-80: the imports, newest first, with the pager. */
export async function listImports(ctx: AuthContext, query: { page?: number; limit?: number }) {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, RIGHT, { unitId: 'ANY', access: 'read' });
    const { page, limit } = pageRequest(query, 10, 50);
    const total = await tx.importJob.count();
    const current = pageWithin(page, limit, total);
    const items = await tx.importJob.findMany({ orderBy: { createdAt: 'desc' }, skip: (current - 1) * limit, take: limit, include });
    return { items: items.map(viewOf), pagination: { page: current, limit, total } };
  });
}

/** One import with its rows (paged; errors first when asked). */
export async function importDetail(ctx: AuthContext, id: string, query: { state?: string; page?: number; limit?: number }) {
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, RIGHT, { unitId: 'ANY', access: 'read' });
    const row = await tx.importJob.findUnique({ where: { id }, include });
    if (!row) throw notFound();
    const { page, limit } = pageRequest(query, 50, 200);
    const state = ['VALID', 'ERROR', 'SKIPPED', 'IMPORTED'].includes(query.state ?? '')
      ? (query.state as ImportRowView['state'])
      : undefined;
    const where = { importJobId: id, ...(state ? { state } : {}) };
    const total = await tx.importRow.count({ where });
    const current = pageWithin(page, limit, total);
    const rows = await tx.importRow.findMany({ where, orderBy: { rowNo: 'asc' }, skip: (current - 1) * limit, take: limit });
    return {
      job: viewOf(row),
      rows: rows.map((entry): ImportRowView => ({
        rowNo: entry.rowNo,
        raw: entry.raw as Record<string, string>,
        state: entry.state,
        problems: entry.errors as unknown as RowProblem[],
        target: entry.targetEntityType && entry.targetEntityId ? { type: entry.targetEntityType, id: entry.targetEntityId } : null,
      })),
      pagination: { page: current, limit, total },
    };
  });
}

/** The template of a type: its columns and an example row. */
export function importTemplate(type: string, options: Record<string, string> = {}): { fileName: string; bytes: Uint8Array } {
  const def = typeOf(type);
  return { fileName: `vorlage-${type}.csv`, bytes: writeCsv([[...def.columns], def.example(options)]) };
}

/** IM-7: the job `imports.expire`. Rows and files older than the keep days go; the job stays. */
export async function expireImports(now = new Date()): Promise<{ removed: number }> {
  const keepDays = await withScope(systemScope('imports: expire'), (tx) => getSetting(tx, IMPORT_SETTINGS.keepDays));
  const due = await withScope(systemScope('imports: expire'), (tx) =>
    tx.importJob.findMany({
      where: { rowsRemovedAt: null, createdAt: { lte: new Date(now.getTime() - keepDays * 86_400_000) } },
      select: { id: true, storageKey: true },
      take: 500,
    }),
  );
  for (const job of due) {
    if (job.storageKey) await fileStorage().remove(job.storageKey);
    await withScope(systemScope('imports: expire'), async (tx) => {
      await tx.importRow.deleteMany({ where: { importJobId: job.id } });
      await tx.importJob.update({ where: { id: job.id }, data: { storageKey: null, rowsRemovedAt: now } });
    });
  }
  return { removed: due.length };
}
