// My Approvals (slice 2e part 3; COM-13, COM-14; PLAT-35; rules AP-1 to AP-7, decisions D-9 to D-11).
// One table for every later module: a request is written in the transaction that makes something wait
// (`openApproval`) and closed in the one that decides it (`closeApproval`) or makes it moot
// (`cancelApproval`) (AP-1). Deciding is always the source's own rule (the list-value review:
// `reviewMasterValue`), so COM-14 and the source's own screen decide the same way (AP-3). Who may decide
// is worked out from the source's right when the list is read (AP-2); the per-person rows come with
// substitutes (build step 3). Task reviews stay in My Tasks (AP-7, D-10).
import { withScope, type Tx } from '../../db/scope';
import { writeAudit } from '../audit/audit.service';
import { AppError } from '../errors';
import { newId } from '../ids';
import { isUuid } from '../lists';
import { notify } from '../notifications/notify';
import { SYSTEM_ACTOR } from '../actor';
import { moduleAvailability, type ModuleAvailability } from '../rights/engine/authorize';
import { actorOf, scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';
import { APPROVAL_SOURCES, APPROVAL_SOURCE_KEYS, isApprovalSource, type ApprovalSource, type ApprovalSourceKey } from './sources';

export type ApprovalStatus = 'FOR_APPROVAL' | 'APPROVED' | 'REJECTED' | 'RETURNED' | 'CANCELLED';

export interface ApprovalRow {
  id: string;
  source: ApprovalSourceKey;
  unit: { id: string; shortName: string; name: string } | null;
  entityType: string;
  entityId: string;
  summary: string;
  requestedBy: string | null;
  requestedAt: string;
}

export interface ApprovalList {
  items: ApprovalRow[];
  nextCursor: string | null;
  /** Open requests per source the reader may decide (the kind filter and the menu). */
  counts: Record<string, number>;
  total: number;
}

export interface ApprovalDetail extends ApprovalRow {
  status: ApprovalStatus;
  outcome: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  reason: string | null;
  version: number;
  /** The request still waits; the reader decides it through its source. */
  may: { decide: boolean };
}

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');

const holdsGroup = (ctx: AuthContext, right: string) => {
  const info = ctx.grants.group.get(right);
  return info !== undefined && info.missing.length === 0 && info.scopes.length > 0;
};
const scopesIn = (ctx: AuthContext, right: string, unitId: string): readonly string[] => {
  const info = ctx.grants.units.get(unitId)?.get(right);
  return info !== undefined && info.missing.length === 0 ? info.scopes.filter((scope) => scope !== 'SUMMARY') : [];
};
const holdsIn = (ctx: AuthContext, right: string, unitId: string) => scopesIn(ctx, right, unitId).length > 0;

/**
 * T-39: in one hotel, which requests of a source routed by department the reader may decide: all with the right for the
 * whole hotel, those of the departments they head today with DEPARTMENT; null: none.
 */
function departmentsIn(ctx: AuthContext, source: ApprovalSource, unitId: string): Record<string, unknown> | null {
  const scopes = scopesIn(ctx, source.right, unitId);
  if (scopes.includes('ALL')) return { unitId };
  const headed = ctx.headedDepartments.get(unitId) ?? [];
  return scopes.includes('DEPARTMENT') && headed.length > 0 ? { unitId, unitDepartmentId: { in: headed } } : null;
}

/** T-39: never the reader's own (a request without a subject is not excluded). */
const notMine = (ctx: AuthContext) =>
  ctx.principal.employeeId ? { OR: [{ subjectEmployeeId: null }, { subjectEmployeeId: { not: ctx.principal.employeeId } }] } : {};

/**
 * Review 11 F-07 (R-4): the hotels where each source's module is usable for the reader (the stage rules of
 * `authorize`: Live; a pilot open to them; Test or a closed pilot only for who manages modules). A source without a
 * module counts everywhere (absent from the map).
 */
type Usable = ReadonlyMap<ApprovalSourceKey, ReadonlySet<string>>;
async function usableUnits(tx: Tx, ctx: AuthContext): Promise<Usable> {
  const usable = new Map<ApprovalSourceKey, Set<string>>();
  for (const key of APPROVAL_SOURCE_KEYS) {
    const source: ApprovalSource = APPROVAL_SOURCES[key];
    if (!source.module || source.level === 'group') continue;
    const units = new Set<string>();
    for (const unitId of ctx.grants.unitIds) if ((await moduleAvailability(tx, ctx, source.module, unitId)) === 'usable') units.add(unitId);
    usable.set(key, units);
  }
  return usable;
}

/** AP-2: the requests of a source the reader may decide, as a condition (null: none). */
function decidable(ctx: AuthContext, key: ApprovalSourceKey, usable: Usable) {
  const source: ApprovalSource = APPROVAL_SOURCES[key];
  if (source.level === 'group') return holdsGroup(ctx, source.right) ? { source: key } : null;
  const own = source.notToSubject ? notMine(ctx) : {};
  const open = usable.get(key);
  const unitIds = ctx.grants.unitIds.filter((unitId) => !open || open.has(unitId));
  if (source.byDepartment) {
    const branches = unitIds.map((unitId) => departmentsIn(ctx, source, unitId)).filter((b) => b !== null);
    return branches.length > 0 ? { AND: [{ source: key }, { OR: branches }, own] } : null;
  }
  const units = unitIds.filter((unitId) => holdsIn(ctx, source.right, unitId));
  return units.length > 0 ? { AND: [{ source: key }, { unitId: { in: units } }, own] } : null;
}

function mine(ctx: AuthContext, usable: Usable, only?: string | null) {
  const keys = APPROVAL_SOURCE_KEYS.filter((key) => !only || key === only);
  const conditions = keys.map((key) => decidable(ctx, key, usable)).filter((entry) => entry !== null);
  return conditions.length > 0 ? { OR: conditions } : null;
}

/** Review 11 F-07: where a request's source module stands for the reader in its hotel ('usable' without a module). */
async function availabilityOf(tx: Tx, ctx: AuthContext, key: string, unitId: string | null): Promise<ModuleAvailability> {
  if (!isApprovalSource(key) || unitId === null) return 'usable';
  const source: ApprovalSource = APPROVAL_SOURCES[key];
  return source.module && source.level === 'unit' ? moduleAvailability(tx, ctx, source.module, unitId) : 'usable';
}

/** Where a request stands, for `mayDecide`: its hotel, and for the sources that ask, its department and subject. */
export interface ApprovalPlace {
  unitId: string | null;
  unitDepartmentId?: string | null;
  subjectEmployeeId?: string | null;
}

/** May this person decide requests of this source there? (The fan-out asks too, through `getApproval`.) */
export function mayDecide(ctx: AuthContext, key: string, place: ApprovalPlace): boolean {
  if (!isApprovalSource(key)) return false;
  const source: ApprovalSource = APPROVAL_SOURCES[key];
  if (source.notToSubject && place.subjectEmployeeId && place.subjectEmployeeId === ctx.principal.employeeId) return false;
  if (source.level === 'group') return holdsGroup(ctx, source.right);
  if (place.unitId === null) return false;
  if (!source.byDepartment) return holdsIn(ctx, source.right, place.unitId);
  const scopes = scopesIn(ctx, source.right, place.unitId);
  if (scopes.includes('ALL')) return true;
  const headed = ctx.headedDepartments.get(place.unitId) ?? [];
  return scopes.includes('DEPARTMENT') && !!place.unitDepartmentId && headed.includes(place.unitDepartmentId);
}

const include = {
  unit: { select: { id: true, shortName: true, name: true } },
  requestedBy: { select: { displayName: true } },
  decidedBy: { select: { displayName: true } },
} as const;
type Loaded = NonNullable<Awaited<ReturnType<typeof loadRequest>>>;
const loadRequest = (tx: Tx, where: { id: string }) => tx.approvalRequest.findUnique({ where, include });

function rowOf(row: Loaded): ApprovalRow {
  return {
    id: row.id,
    source: row.source as ApprovalSourceKey,
    unit: row.unit,
    entityType: row.entityType,
    entityId: row.entityId,
    summary: row.summary,
    requestedBy: row.requestedBy?.displayName ?? null,
    requestedAt: row.requestedAt.toISOString(),
  };
}

export interface OpenApprovalInput {
  source: ApprovalSourceKey;
  unitId: string | null;
  entityId: string;
  summary: string;
  /** T-39: the record's department, for a source routed by department. */
  unitDepartmentId?: string | null;
  /** T-39: the person the request is about, for a source that never shows it to them. */
  subjectEmployeeId?: string | null;
}

/**
 * AP-1: a request for a decision, in the caller's transaction; who may decide is told (AP-5,
 * `approvals.requested`). A record that already waits keeps its one open request. `ctx` null: the portal opened it
 * (an automatic correction, T-34), asked by nobody.
 */
export async function openApproval(tx: Tx, ctx: AuthContext | null, input: OpenApprovalInput): Promise<string> {
  const source = APPROVAL_SOURCES[input.source];
  const open = await tx.approvalRequest.findFirst({
    where: { entityType: source.recordType, entityId: input.entityId, kind: 'DECISION', status: 'FOR_APPROVAL' },
    select: { id: true },
  });
  if (open) return open.id;
  const id = newId();
  const now = ctx?.now ?? new Date();
  await tx.approvalRequest.create({
    data: {
      id,
      unitId: input.unitId,
      source: input.source,
      entityType: source.recordType,
      entityId: input.entityId,
      summary: input.summary,
      unitDepartmentId: input.unitDepartmentId ?? null,
      subjectEmployeeId: input.subjectEmployeeId ?? null,
      requestedById: ctx?.principal.userId ?? null,
      requestedAt: now,
    },
  });
  await writeAudit(tx, ctx ? actorOf(ctx, input.unitId) : SYSTEM_ACTOR, {
    unitId: input.unitId,
    module: 'platform',
    entityType: 'ApprovalRequest',
    entityId: id,
    root: { entityType: source.recordType, entityId: input.entityId },
    action: 'CREATE',
    changes: [{ field: 'status', old: null, new: 'FOR_APPROVAL' }],
  });
  const hotel = input.unitId ? await tx.unit.findUnique({ where: { id: input.unitId }, select: { shortName: true } }) : null;
  await notify(tx, {
    event: 'approvals.requested',
    recordType: 'ApprovalRequest',
    recordId: id,
    unitId: input.unitId,
    recipients:
      source.level === 'group'
        ? { groupHolders: { right: source.right } }
        : { holders: { right: source.right, unitId: input.unitId as string } },
    actorUserId: ctx?.principal.userId ?? null,
    params: {
      summary: input.summary,
      kind: KIND_OF[input.source],
      hotel: hotel?.shortName ?? '',
      actor: ctx?.principal.displayName ?? SYSTEM_ACTOR.label,
      href: `/approvals?open=${id}`,
    },
    dedupeKey: `approvals.requested:${id}`,
  });
  return id;
}

/** The word `approvals.requested` names each kind by. */
const KIND_OF: Record<ApprovalSourceKey, string> = { 'masterdata.local-value': 'localValue', 'time.correction': 'timeCorrection' };

/** The open request of a record, held for the rest of the transaction (two decisions: one waits). */
async function openOf(tx: Tx, entityType: string, entityId: string): Promise<{ id: string; unitId: string | null } | null> {
  const rows = await tx.$queryRaw<{ id: string; unit_id: string | null }[]>`
    SELECT id, unit_id FROM approval_requests
    WHERE entity_type = ${entityType} AND entity_id = ${entityId}::uuid AND kind = 'DECISION' AND status = 'FOR_APPROVAL'
    FOR UPDATE`;
  const row = rows[0];
  return row ? { id: row.id, unitId: row.unit_id } : null;
}

/** AP-1, AP-3: the source decided; its request is closed with the source's own word for it. */
export async function closeApproval(
  tx: Tx,
  ctx: AuthContext,
  input: {
    entityType: string;
    entityId: string;
    status: Exclude<ApprovalStatus, 'FOR_APPROVAL' | 'CANCELLED'>;
    outcome: string;
    reason: string | null;
  },
): Promise<void> {
  const open = await openOf(tx, input.entityType, input.entityId);
  if (!open) return;
  await tx.approvalRequest.update({
    where: { id: open.id },
    data: {
      status: input.status,
      outcome: input.outcome,
      reason: input.reason,
      decidedById: ctx.principal.userId,
      decidedAt: ctx.now,
      version: { increment: 1 },
      updatedAt: ctx.now,
    },
  });
  await writeAudit(tx, actorOf(ctx, open.unitId), {
    unitId: open.unitId,
    module: 'platform',
    entityType: 'ApprovalRequest',
    entityId: open.id,
    action: 'APPROVE',
    changes: [
      { field: 'status', old: 'FOR_APPROVAL', new: input.status },
      { field: 'outcome', old: null, new: input.outcome },
    ],
    ...(input.reason ? { reason: input.reason } : {}),
  });
}

/** AP-4: the record no longer waits (a value deactivated meanwhile): its request is "no longer needed". */
export async function cancelApproval(
  tx: Tx,
  ctx: AuthContext,
  input: { entityType: string; entityId: string; reason: string },
): Promise<void> {
  const open = await openOf(tx, input.entityType, input.entityId);
  if (!open) return;
  await tx.approvalRequest.update({
    where: { id: open.id },
    data: {
      status: 'CANCELLED',
      reason: input.reason,
      decidedById: ctx.principal.userId,
      decidedAt: ctx.now,
      version: { increment: 1 },
      updatedAt: ctx.now,
    },
  });
  await writeAudit(tx, actorOf(ctx, open.unitId), {
    unitId: open.unitId,
    module: 'platform',
    entityType: 'ApprovalRequest',
    entityId: open.id,
    action: 'STATUS_CHANGE',
    changes: [{ field: 'status', old: 'FOR_APPROVAL', new: 'CANCELLED' }],
    reason: input.reason,
  });
}

/**
 * Review 11 F-16: a source routed by department follows its record when the record moves to another department (the
 * time correction with its record's version); in the source's transaction, open requests only.
 */
export async function moveApproval(
  tx: Tx,
  input: { entityType: string; entityIds: readonly string[]; unitDepartmentId: string | null },
): Promise<void> {
  if (input.entityIds.length === 0) return;
  await tx.approvalRequest.updateMany({
    where: { entityType: input.entityType, entityId: { in: [...input.entityIds] }, status: 'FOR_APPROVAL' },
    data: { unitDepartmentId: input.unitDepartmentId, updatedAt: new Date() },
  });
}

/** What the list shows of a record that changed while it waits (a renamed value). */
export async function renameApproval(tx: Tx, input: { entityType: string; entityId: string; summary: string }): Promise<void> {
  await tx.approvalRequest.updateMany({
    where: { entityType: input.entityType, entityId: input.entityId, status: 'FOR_APPROVAL' },
    data: { summary: input.summary, updatedAt: new Date() },
  });
}

/** The number of open requests the person may decide (the menu and the header, AP-2). */
export async function countApprovals(tx: Tx, ctx: AuthContext): Promise<number> {
  const where = mine(ctx, await usableUnits(tx, ctx));
  return where ? tx.approvalRequest.count({ where: { AND: [where, { status: 'FOR_APPROVAL' }] } }) : 0;
}

const encode = (row: { requestedAt: Date; id: string }) => Buffer.from(`${row.requestedAt.toISOString()}|${row.id}`).toString('base64url');
function decode(cursor: string | null | undefined): { at: Date; id: string } | null {
  if (!cursor) return null;
  const [at, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  if (!at || !id || !isUuid(id) || Number.isNaN(Date.parse(at))) return null;
  return { at: new Date(at), id };
}

/** COM-13: what waits for the person's decision now, newest first, by kind (AP-2). */
export async function listApprovals(
  ctx: AuthContext,
  query: { source?: string | null; cursor?: string | null; limit?: number } = {},
): Promise<ApprovalList> {
  const limit = Math.min(Math.max(query.limit ?? 30, 1), 100);
  return withScope(scopeOf(ctx), async (tx) => {
    const usable = await usableUnits(tx, ctx);
    const all = mine(ctx, usable);
    if (!all) return { items: [], nextCursor: null, counts: {}, total: 0 };
    const counts: Record<string, number> = {};
    for (const key of APPROVAL_SOURCE_KEYS) {
      const where = decidable(ctx, key, usable);
      if (where) counts[key] = await tx.approvalRequest.count({ where: { ...where, status: 'FOR_APPROVAL' } });
    }
    const filtered = query.source && isApprovalSource(query.source) ? mine(ctx, usable, query.source) : all;
    const after = decode(query.cursor);
    const rows = filtered
      ? await tx.approvalRequest.findMany({
          where: {
            AND: [
              filtered,
              { status: 'FOR_APPROVAL' },
              ...(after ? [{ OR: [{ requestedAt: { lt: after.at } }, { requestedAt: after.at, id: { lt: after.id } }] }] : []),
            ],
          },
          orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
          take: limit + 1,
          include,
        })
      : [];
    const items = rows.slice(0, limit);
    const last = items[items.length - 1];
    return {
      items: items.map(rowOf),
      nextCursor: rows.length > limit && last ? encode(last) : null,
      counts,
      total: Object.values(counts).reduce((sum, n) => sum + n, 0),
    };
  });
}

/** COM-14: one request, for who may decide its source; also once decided ("already decided") or moot. */
export async function getApproval(ctx: AuthContext, id: string): Promise<ApprovalDetail> {
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const row = await loadRequest(tx, { id });
    if (!row || !mayDecide(ctx, row.source, row)) throw notFound();
    // Review 11 F-07: in Test or a closed pilot the source's own page does not open for the reader, so neither does
    // this; where the module is off the request opens to read and nobody decides it.
    const availability = await availabilityOf(tx, ctx, row.source, row.unitId);
    if (availability === 'not-live' || availability === 'pilot-closed') throw notFound();
    return {
      ...rowOf(row),
      status: row.status,
      outcome: row.outcome,
      decidedBy: row.decidedBy?.displayName ?? null,
      decidedAt: row.decidedAt?.toISOString() ?? null,
      reason: row.reason,
      version: row.version,
      may: { decide: row.status === 'FOR_APPROVAL' && !ctx.viewAs && availability === 'usable' },
    };
  });
}
