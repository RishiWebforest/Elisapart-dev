// Exports (slice 2d part 3; rules EX-1 to EX-4; X-17). A person asks; the answer is the job at once
// (202); the worker makes the file with that person's rights as they are when it runs (rebuilt, never
// stored) and keeps it for `exports.resultKeepDays`; only that person downloads it. In this slice: the
// audit search and its access log, as Excel or CSV (decision D-10). The person's data export of slice 2g
// uses the same table and queue.
import writeXlsxFile from 'write-excel-file/node';
import type { Prisma } from '../../generated/prisma/client';
import { systemScope, withScope, type Tx } from '../../db/scope';
import { recordSensitiveAccess, writeAudit } from '../audit/audit.service';
import {
  accessConditions,
  auditReach,
  entryConditions,
  periodOf,
  readAccess,
  readEntries,
  withoutUnopened,
  type AccessFilters,
  type AuditFilters,
  type AuditRow,
  type AccessRow,
} from '../audit/search';
import { berlinDate, berlinTime } from '../dates';
import { csvFile } from '../csv';
import { AppError } from '../errors';
import { sameIdAgain } from '../same-id';
import { fileStorage } from '../files/storage';
import { isUuid } from '../lists';
import { enqueue, QUEUES } from '../jobs';
import { logger } from '../logger';
import { notify } from '../notifications/notify';
import { authorize } from '../rights/engine/authorize';
import { actorOf, buildAuthContext, scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';
import { EXPORT_SETTINGS } from '../settings/catalogue';
import { getSetting } from '../settings/settings.service';
import { languageIn } from '../languages/text';

export const EXPORT_KINDS = ['audit', 'audit-access'] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];
export const EXPORT_FORMATS = ['XLSX', 'CSV'] as const;
/** ZIP: a person's data export (slice 2g), never asked for through `requestExport`. */
export type ExportFormat = (typeof EXPORT_FORMATS)[number] | 'ZIP';
const BATCH = 500;

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');

export interface ExportView {
  id: string;
  kind: string;
  format: ExportFormat;
  state: 'QUEUED' | 'RUNNING' | 'READY' | 'FAILED' | 'CANCELLED' | 'EXPIRED';
  rowsDone: number;
  rowsTotal: number | null;
  fileName: string | null;
  sizeBytes: number | null;
  createdAt: string;
  expiresAt: string | null;
  period: { from: string; to: string } | null;
}

type Row = Prisma.ExportJobGetPayload<object>;

const viewOf = (row: Row): ExportView => ({
  id: row.id,
  kind: row.kind,
  format: row.format,
  state: row.status,
  rowsDone: row.rowsDone,
  rowsTotal: row.rowsTotal,
  fileName: row.fileName,
  sizeBytes: row.sizeBytes,
  createdAt: row.createdAt.toISOString(),
  expiresAt: row.expiresAt?.toISOString() ?? null,
  period: ((row.parameters as { period?: { from: string; to: string } } | null)?.period ?? null) as ExportView['period'],
});

export interface ExportRequest {
  kind: ExportKind;
  format: ExportFormat;
  filters: AuditFilters & AccessFilters;
}

/** The conditions of an export as this reader may run it: the same as the search on screen (EX-2). */
function conditionsOf(ctx: AuthContext, kind: ExportKind, filters: AuditFilters & AccessFilters) {
  const reach = auditReach(ctx);
  if (!reach) throw new AppError('PERMISSION_DENIED', 403, 'Exporting the audit log needs the right to read it.');
  if (kind === 'audit-access' && !reach.central) throw new AppError('PERMISSION_DENIED', 403, 'The access log is exported centrally only.');
  const period = periodOf(filters, ctx.now);
  const where = kind === 'audit' ? entryConditions(reach, filters, period) : accessConditions(filters, period);
  return { period, where, table: kind === 'audit' ? 'audit.entries' : 'audit.sensitive_access' };
}

async function countRows(tx: Tx, table: string, where: Prisma.Sql, cap: number): Promise<number> {
  const query =
    table === 'audit.entries'
      ? tx.$queryRaw<
          Array<{ n: number }>
        >`SELECT count(*)::int AS n FROM (SELECT 1 FROM audit.entries WHERE ${where} LIMIT ${cap + 1}) AS capped`
      : tx.$queryRaw<
          Array<{ n: number }>
        >`SELECT count(*)::int AS n FROM (SELECT 1 FROM audit.sensitive_access WHERE ${where} LIMIT ${cap + 1}) AS capped`;
  return (await query)[0]?.n ?? 0;
}

/** EX-1: asks for an export under the id the page made; answers the job at once. The same id again returns it. */
export async function requestExport(ctx: AuthContext, id: string, input: ExportRequest): Promise<ExportView> {
  if (ctx.viewAs) throw new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
  if (!isUuid(id)) throw notFound();
  if (!(EXPORT_KINDS as readonly string[]).includes(input.kind) || !(EXPORT_FORMATS as readonly string[]).includes(input.format)) {
    throw new AppError('VALIDATION_ERROR', 400, 'Unknown kind or format.', [{ field: 'format', code: 'invalid', message: 'Invalid' }]);
  }
  const { period, where, table } = conditionsOf(ctx, input.kind, input.filters ?? {});
  return withScope(scopeOf(ctx), async (tx) => {
    // One export of a person at a time (EX-1); their own row is locked by the person's lock. The lock comes
    // first, so the same request sent twice at once finds its own job and not "an export is running" (X-19).
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('export:' || ${ctx.principal.userId}))`;
    const again = await tx.exportJob.findUnique({ where: { id } });
    if (again) return viewOf(again);
    const running = await tx.exportJob.findFirst({
      where: { requestedById: ctx.principal.userId, status: { in: ['QUEUED', 'RUNNING'] } },
      select: { id: true },
    });
    if (running)
      throw new AppError('EXPORT_RUNNING', 409, 'An export of yours is still running.', [
        { field: 'id', code: 'running', message: running.id },
      ]);
    const max = await getSetting(tx, EXPORT_SETTINGS.maxRows);
    // Review 06, F-05: the same rows the search shows.
    const total = await countRows(tx, table, table === 'audit.entries' ? await withoutUnopened(tx, ctx, where) : where, max);
    if (total > max) {
      throw new AppError('EXPORT_TOO_LARGE', 422, `More than ${max} rows: narrow the filters.`, [
        { field: 'filters', code: 'too_large', message: String(max) },
      ]);
    }
    const unit = input.filters?.unit && isUuid(input.filters.unit) ? input.filters.unit : null;
    const filters = Object.fromEntries(Object.entries(input.filters ?? {}).filter(([, value]) => typeof value === 'string' && value));
    const row = await tx.exportJob.create({
      data: {
        id,
        unitId: unit,
        requestedById: ctx.principal.userId,
        kind: input.kind,
        // Review 05, F-30: the hotels it covers, for the check at download.
        parameters: {
          filters,
          period: { from: period.from, to: period.to },
          reach: { central: auditReach(ctx)?.central ?? false, units: [...(auditReach(ctx)?.units ?? [])] },
        },
        format: input.format,
        rowsTotal: total,
      },
    });
    await enqueue(tx, QUEUES.exportsRun, { jobId: id });
    // EX-3: the export itself is in the audit log and the access log.
    await writeAudit(tx, actorOf(ctx, unit), {
      unitId: unit,
      module: 'platform',
      entityType: 'ExportJob',
      entityId: id,
      action: 'EXPORT',
      changes: [
        { field: 'kind', old: null, new: input.kind },
        { field: 'format', old: null, new: input.format },
        { field: 'period', old: null, new: `${period.from} – ${period.to}` },
        { field: 'filters', old: null, new: filters },
        { field: 'rows', old: null, new: total },
      ],
    });
    await recordSensitiveAccess(tx, {
      unitId: unit,
      userId: ctx.viewAs?.admin?.principal.userId ?? ctx.principal.userId,
      accessType: 'EXPORT',
      entityType: 'ExportJob',
      entityId: id,
      permissionKey: input.kind === 'audit-access' || !unit ? 'admin.audit_search_central' : 'platform.audit_view_unit',
    });
    return viewOf(row);
  }).catch((error: unknown) =>
    // X-19: the id of another person's export (their rows are hidden from this caller).
    sameIdAgain(error, () =>
      withScope(scopeOf(ctx), async (tx) => {
        const row = await tx.exportJob.findUnique({ where: { id } });
        return row ? viewOf(row) : null;
      }),
    ),
  );
}

/** One export of the person. */
export async function exportJob(ctx: AuthContext, id: string): Promise<ExportView> {
  if (!isUuid(id)) throw notFound();
  const row = await withScope(scopeOf(ctx), (tx) => tx.exportJob.findUnique({ where: { id } }));
  if (!row) throw notFound();
  return viewOf(row);
}

/** The person's newest export of a kind from the last days, for the banner of SA-13; null when none. */
export async function latestExport(ctx: AuthContext, kinds: readonly string[] = EXPORT_KINDS): Promise<ExportView | null> {
  const row = await withScope(scopeOf(ctx), (tx) =>
    tx.exportJob.findFirst({
      where: { kind: { in: [...kinds] }, status: { not: 'EXPIRED' }, createdAt: { gt: new Date(ctx.now.getTime() - 7 * 86_400_000) } },
      orderBy: { createdAt: 'desc' },
    }),
  );
  return row ? viewOf(row) : null;
}

/** EX-4: the person stops their export while it waits or runs. */
export async function cancelExport(ctx: AuthContext, id: string): Promise<ExportView> {
  if (ctx.viewAs) throw new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM export_jobs WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.exportJob.findUnique({ where: { id } });
    if (!row) throw notFound();
    if (row.status !== 'QUEUED' && row.status !== 'RUNNING')
      throw new AppError('INVALID_STATE', 409, 'Only a waiting or running export is stopped.');
    return viewOf(await tx.exportJob.update({ where: { id }, data: { status: 'CANCELLED', finishedAt: ctx.now } }));
  });
}

/**
 * EX-4, EX-5: the file, for its person only, while it is kept. Review 04, F-15: not in a view as another
 * person (the file was made with that person's rights, for them); only while the asker still holds the
 * right the export needed; and not past its last day, to the minute (the nightly job only tidies up).
 */
export async function exportContent(ctx: AuthContext, id: string): Promise<{ fileName: string; bytes: Buffer; contentType: string }> {
  if (ctx.viewAs) throw new AppError('VIEW_AS_READ_ONLY', 403, 'An export file is not handed out while viewing as another person.');
  const job = await exportJob(ctx, id);
  if (job.state !== 'READY' || !job.fileName) throw new AppError('EXPORT_NOT_READY', 409, 'This export is not ready to download.');
  const row = await withScope(scopeOf(ctx), async (tx) => {
    const found = await tx.exportJob.findUniqueOrThrow({
      where: { id },
      select: { storageKey: true, kind: true, parameters: true, expiresAt: true },
    });
    if (found.kind === 'person') await authorize(tx, ctx, 'admin.data_export_person', { unitId: null, access: 'read' });
    return found;
  });
  if (row.expiresAt && row.expiresAt.getTime() <= ctx.now.getTime()) throw notFound();
  if (row.kind !== 'person') {
    // The audit log and the access log: the same check as when the export was asked for.
    const stored = row.parameters as unknown as {
      filters?: AuditFilters & AccessFilters;
      period?: { from: string; to: string };
      reach?: { central: boolean; units: string[] };
    };
    // F-30: the reader still holds the right in every hotel the export covers (one asked for, or all it
    // covered when it was made); an export from before this rule is handed out only centrally.
    const now = auditReach(ctx);
    const unit = stored.filters?.unit;
    const covered = unit && unit !== 'group' ? [unit] : stored.reach ? (stored.reach.central ? null : stored.reach.units) : null;
    if (!now?.central && (covered === null || covered.some((u) => !now?.units.includes(u))))
      throw new AppError('PERMISSION_DENIED', 403, 'This export covers a hotel whose audit log you no longer read.');
    conditionsOf(ctx, row.kind as ExportKind, { ...(stored.filters ?? {}), from: stored.period?.from, to: stored.period?.to });
  }
  // Review 05, F-38: a file the store has lost answers "not available", not a server error.
  if (!row.storageKey || !(await fileStorage().exists(row.storageKey)))
    throw new AppError('FILE_CONTENT_MISSING', 404, 'The content of this export is not available.');
  const bytes = await fileStorage().get(row.storageKey);
  return {
    fileName: job.fileName,
    bytes,
    contentType:
      job.format === 'ZIP'
        ? 'application/zip'
        : job.format === 'XLSX'
          ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          : 'text/csv; charset=utf-8',
  };
}

// ── The worker ────────────────────────────────────────────────────────────────

const HEADERS: Record<'de' | 'en', Record<ExportKind, string[]>> = {
  de: {
    audit: ['Datum', 'Uhrzeit', 'Person', 'Hotel', 'Modul', 'Datensatz', 'Teil', 'Vorgangsnummer', 'Art', 'Feld', 'Alt', 'Neu', 'Grund'],
    'audit-access': ['Datum', 'Uhrzeit', 'Person', 'Hotel', 'Zugriff', 'Datensatz', 'Von wem', 'Feld', 'Recht', 'Hinweis'],
  },
  en: {
    audit: ['Date', 'Time', 'Person', 'Hotel', 'Module', 'Record', 'Part', 'Process number', 'Kind', 'Field', 'Old', 'New', 'Reason'],
    'audit-access': ['Date', 'Time', 'Person', 'Hotel', 'Access', 'Record', 'Whose', 'Field', 'Right', 'Note'],
  },
};
const HIDDEN = { de: 'geändert', en: 'changed' };

function cellOf(value: unknown, names: Record<string, string>): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return names[value] ?? value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map((item) => cellOf(item, names)).join(', ');
  return JSON.stringify(value);
}

/** One line per changed field (an entry without fields is one line). */
function auditLines(rows: AuditRow[], units: Map<string, string>, locale: 'de' | 'en'): string[][] {
  const lines: string[][] = [];
  for (const row of rows) {
    const at = new Date(row.at);
    const base = [
      berlinDate(at).split('-').reverse().join('.'),
      berlinTime(at),
      row.actor.kind === 'SYSTEM' ? 'System' : row.actor.label,
      row.unitId ? (units.get(row.unitId) ?? '') : '',
      row.module,
      `${row.record.type}${row.record.label ? ` · ${row.record.label}` : ''}`,
      row.entity === row.rootType ? '' : `${row.entity}${row.names[row.entityId] ? ` · ${row.names[row.entityId]}` : ''}`,
      row.processNumber ?? '',
      row.action,
    ];
    if (row.changes.length === 0) lines.push([...base, '', '', '', row.reason ?? '']);
    for (const change of row.changes) {
      lines.push([
        ...base,
        change.field,
        change.hidden ? HIDDEN[locale] : cellOf(change.old, row.names),
        change.hidden ? HIDDEN[locale] : cellOf(change.new, row.names),
        row.reason ?? '',
      ]);
    }
  }
  return lines;
}

function accessLines(rows: AccessRow[], units: Map<string, string>): string[][] {
  return rows.map((row) => {
    const at = new Date(row.at);
    return [
      berlinDate(at).split('-').reverse().join('.'),
      berlinTime(at),
      row.person.label,
      row.unitId ? (units.get(row.unitId) ?? '') : '',
      row.kind,
      row.record ? `${row.record.type}${row.record.label ? ` · ${row.record.label}` : ''}` : '',
      row.subject ?? '',
      row.fieldKey ?? '',
      row.permissionKey ?? '',
      [row.viewAs ? 'view-as' : null, row.support ? 'support' : null, row.viaDelegation ? 'delegation' : null].filter(Boolean).join(', '),
    ];
  });
}

/** CSV for Excel (`platform/csv.ts`; EX-6: a cell that could be a formula is written as text). */
const csvOf = (lines: string[][]): Buffer => csvFile(lines);

async function finish(jobId: string, data: Prisma.ExportJobUpdateInput): Promise<void> {
  await withScope(systemScope('exports: run'), (tx) => tx.exportJob.update({ where: { id: jobId }, data }));
}

async function tell(job: Row, event: 'exports.export.ready' | 'exports.export.failed', params: Record<string, string>): Promise<void> {
  await withScope(systemScope('exports: tell'), (tx) =>
    notify(tx, {
      event,
      recordType: 'ExportJob',
      recordId: job.id,
      unitId: job.unitId,
      recipients: { users: [job.requestedById] },
      actorUserId: null,
      params,
      dedupeKey: `${event}:${job.id}`,
    }),
  );
}

/** EX-2: the job `exports.run`. Rebuilds the person's rights; a right lost meanwhile ends it as failed. */
export async function runExport({ jobId }: { jobId: string }): Promise<{ rows: number; state: string }> {
  const job = await withScope(systemScope('exports: run'), (tx) => tx.exportJob.findUnique({ where: { id: jobId } }));
  if (!job || job.status !== 'QUEUED') return { rows: 0, state: job?.status ?? 'missing' };
  // Slice 2g (D-5): a person's data export runs on the same queue, made by the privacy module.
  if (job.kind === 'person') {
    const { runPersonExport } = await import('../privacy/person-export');
    return runPersonExport(jobId);
  }
  await finish(jobId, { status: 'RUNNING', startedAt: new Date() });
  const kind = job.kind as ExportKind;
  const parameters = job.parameters as unknown as { filters: AuditFilters & AccessFilters; period: { from: string; to: string } };
  const name = `${kind === 'audit' ? 'audit' : 'zugriffe'}-${parameters.period.from}-${parameters.period.to}.${job.format === 'XLSX' ? 'xlsx' : 'csv'}`;
  try {
    const ctx = await buildAuthContext(job.requestedById);
    const locale = languageIn(HEADERS, ctx.principal.locale);
    const { where } = conditionsOf(ctx, kind, { ...parameters.filters, from: parameters.period.from, to: parameters.period.to });
    const lines: string[][] = [];
    let rows = 0;
    let cursor: string | null = null;
    const units = new Map(
      (await withScope(scopeOf(ctx), (tx) => tx.unit.findMany({ select: { id: true, shortName: true } }))).map((unit) => [
        unit.id,
        unit.shortName,
      ]),
    );
    for (;;) {
      const page: { lines: string[][]; next: string | null; count: number } = await withScope(scopeOf(ctx), async (tx) => {
        if (kind === 'audit') {
          const { rows: found, next } = await readEntries(tx, ctx, await withoutUnopened(tx, ctx, where), {
            cursor,
            limit: BATCH,
            log: false,
          });
          return { lines: auditLines(found, units, locale), next, count: found.length };
        }
        const { rows: found, next } = await readAccess(tx, ctx, where, { cursor, limit: BATCH });
        return { lines: accessLines(found, units), next, count: found.length };
      });
      lines.push(...page.lines);
      rows += page.count;
      const state = await withScope(systemScope('exports: run'), async (tx) => {
        const fresh = await tx.exportJob.findUniqueOrThrow({ where: { id: jobId }, select: { status: true } });
        if (fresh.status === 'RUNNING') await tx.exportJob.update({ where: { id: jobId }, data: { rowsDone: rows } });
        return fresh.status;
      });
      if (state === 'CANCELLED') return { rows, state };
      if (!page.next) break;
      cursor = page.next;
    }
    const header = HEADERS[locale][kind];
    const bytes =
      job.format === 'XLSX'
        ? await writeXlsxFile([header.map((value) => ({ value, fontWeight: 'bold' as const })), ...lines], {
            stickyRowsCount: 1,
          }).toBuffer()
        : csvOf([header, ...lines]);
    const key = `exports/${job.requestedById}/${jobId}/${name}`;
    await fileStorage().put(key, bytes);
    const keepDays = await withScope(systemScope('exports: run'), (tx) => getSetting(tx, EXPORT_SETTINGS.keepDays));
    const expiresAt = new Date(Date.now() + keepDays * 86_400_000);
    await finish(jobId, {
      status: 'READY',
      rowsDone: rows,
      storageKey: key,
      fileName: name,
      sizeBytes: bytes.length,
      finishedAt: new Date(),
      expiresAt,
    });
    await tell(job, 'exports.export.ready', { name, date: berlinDate(expiresAt).split('-').reverse().join('.') });
    return { rows, state: 'READY' };
  } catch (error) {
    logger.warn({ jobId, err: error }, 'export failed');
    const reason = error instanceof AppError ? error.code : 'INTERNAL_ERROR';
    await finish(jobId, { status: 'FAILED', error: reason, finishedAt: new Date() });
    await tell(job, 'exports.export.failed', { name });
    return { rows: 0, state: 'FAILED' };
  }
}

/** EX-4: the nightly job `exports.expire`: files past their keeping days are removed. */
export async function expireExports(now = new Date()): Promise<{ expired: number }> {
  const due = await withScope(systemScope('exports: expire'), (tx) =>
    tx.exportJob.findMany({ where: { status: 'READY', expiresAt: { lte: now } }, select: { id: true, storageKey: true } }),
  );
  for (const job of due) {
    if (job.storageKey) await fileStorage().remove(job.storageKey);
    await finish(job.id, { status: 'EXPIRED', storageKey: null });
  }
  return { expired: due.length };
}
