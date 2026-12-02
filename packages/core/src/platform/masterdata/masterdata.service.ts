// Master data (slice 2a part 3; PLAT-61, PLAT-62, PLAT-63 · SA-08 central, ADM-79 local, COM-30 pick):
// the values of the governed lists. Central values belong to the group, local values to one hotel and
// are mapped to a central value. Nothing is deleted. Rules MD-1 to MD-9: `CLAUDE.md` in this folder.
import { isUniqueViolation, raisedByDatabase } from '../../db/conflicts';
import { cancelApproval, closeApproval, openApproval, renameApproval } from '../approvals/approvals.service';
import { Prisma } from '../../generated/prisma/client';
import { withScope, type Tx } from '../../db/scope';
import { diffChanges, writeAudit } from '../audit/audit.service';
import { AppError } from '../errors';
import { isUuid, likeText, pageRequest, pageWithin, sortOf, sortText, type Sort } from '../lists';
import { lockMasterList } from '../locks';
import { notify } from '../notifications/notify';
import { authorize, can, holdsGroupRight, unitsWhere } from '../rights/engine/authorize';
import { actorOf, scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';
import { MASTER_LISTS, masterList, type MasterListDef } from './lists';

const CENTRAL = 'admin.master_data_central';
const LOCAL = 'admin.master_data_local';

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const versionConflict = () => new AppError('VERSION_CONFLICT', 409, 'Someone else changed this in the meantime. Please reload.');
const invalidState = (message: string) => new AppError('INVALID_STATE', 409, message);
/** AP-3 (slice 2e): another review came first. */
const alreadyDecided = () => new AppError('ALREADY_DECIDED', 409, 'This value has been reviewed already.');
const validation = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);
const nameTaken = (field = 'label', where: 'list' | 'local' = 'list') =>
  new AppError('VALUE_NAME_TAKEN', 409, 'A value with this name already exists in the list.', [
    {
      field,
      code: where === 'local' ? 'local' : 'taken',
      message: where === 'local' ? 'A hotel uses this name for a local value' : 'Already in use',
    },
  ]);
/** MD-4: the answer names the central value the hotel should use instead. */
const synonymOfCentral = (central: { id: string; label: string }) =>
  new AppError('SYNONYM_OF_CENTRAL', 409, `"${central.label}" is the central value for this.`, [
    { field: 'label', code: central.id, message: central.label },
  ]);
const localNotAllowed = () => new AppError('LOCAL_NOT_ALLOWED', 422, 'This list is kept by Central only.');
const mappingRequired = () =>
  new AppError('CENTRAL_MAPPING_REQUIRED', 422, 'A local value needs the central value it belongs to.', [
    { field: 'centralMappingId', code: 'required', message: 'Required' },
  ]);
const hasMappings = (count: number) =>
  new AppError('VALUE_HAS_MAPPINGS', 409, 'Local values of hotels belong to this value. Name the value they belong to from now on.', [
    { field: 'replacedById', code: String(count), message: 'Local values mapped to this one' },
  ]);

export type MasterReviewStatus = 'NOT_REQUIRED' | 'PENDING' | 'MERGED' | 'KEPT_LOCAL' | 'ADOPTED';
export type MasterReviewOutcome = 'MERGE' | 'KEEP_LOCAL' | 'ADOPT_CENTRAL';

export interface MasterListRow {
  key: string;
  label: { de: string; en: string };
  module: string;
  storage: 'GENERIC' | 'OWN_TABLE';
  allowsLocal: boolean;
  reviewLocal: boolean;
  /** A list with a table of its own: where it is kept. */
  screen: string | null;
  /** Values the reader sees (central, and the local ones of their hotels), and how many wait for review. */
  counts: { values: number; toReview: number } | null;
}

export interface MasterListsView {
  lists: MasterListRow[];
  may: { central: boolean; local: boolean };
}

interface ValueRef {
  id: string;
  label: string;
}

export interface MasterValueRow {
  id: string;
  listKey: string;
  label: string;
  labelEn: string | null;
  synonyms: string[];
  origin: 'CENTRAL' | 'LOCAL';
  /** The hotel of a local value. */
  unit: { id: string; shortName: string } | null;
  centralMapping: ValueRef | null;
  /** On a central value: the hotels' local values mapped to it. */
  mappedLocals: (ValueRef & { unitShortName: string; active: boolean })[];
  reviewStatus: MasterReviewStatus;
  reviewNote: string | null;
  active: boolean;
  /** The day the value went out of use (YYYY-MM-DD, Berlin is not needed: shown as a day). */
  deactivatedAt: string | null;
  replacedBy: ValueRef | null;
  /** Records that carry the value, as far as the reader sees them (rule MD-9). */
  used: number;
  version: number;
  may: { edit: boolean; review: boolean };
}

export interface MasterValueDetail extends MasterValueRow {
  usedIn: { noun: string; count: number }[];
}

export interface MasterValueList {
  list: MasterListRow;
  unitId: string | null;
  items: MasterValueRow[];
  pagination: { page: number; limit: number; total: number };
  sort: string;
  counts: { active: number; deactivated: number; toReview: number };
  may: { central: boolean; local: boolean };
}

const include = {
  unit: { select: { id: true, shortName: true } },
  centralMapping: { select: { id: true, label: true } },
  replacedBy: { select: { id: true, label: true } },
  mappedLocals: {
    select: { id: true, label: true, active: true, unitId: true, unit: { select: { shortName: true } } },
    orderBy: { label: 'asc' as const },
  },
};
type Loaded = Prisma.MasterValueGetPayload<{ include: typeof include }>;

const fold = (text: string) => text.trim().toLowerCase();
const english = (labels: unknown): string | null => {
  const en = (labels as { en?: unknown } | null)?.en;
  return typeof en === 'string' && en.trim() ? en : null;
};

const listRow = (list: MasterListDef, counts: MasterListRow['counts']): MasterListRow => ({
  key: list.key,
  label: list.label,
  module: list.module,
  storage: list.storage,
  allowsLocal: list.allowsLocal,
  reviewLocal: list.reviewLocal,
  screen: list.screen ?? null,
  counts,
});

/** The list a value request names: a generic one, or "not found". */
function genericList(key: string): MasterListDef {
  const list = masterList(key);
  if (!list || list.storage !== 'GENERIC') throw notFound();
  return list;
}

interface Rights {
  central: boolean;
  /** Hotels where the reader holds the local right. */
  localIn: (unitId: string) => Promise<boolean>;
}

async function rightsOf(tx: Tx, ctx: AuthContext, access: 'read' | 'write'): Promise<Rights> {
  return {
    central: await can(tx, ctx, CENTRAL, { unitId: null, access }),
    localIn: (unitId) => can(tx, ctx, LOCAL, { unitId, access }),
  };
}

/** MD-1: reading the lists needs the central right, or the local one in the hotel asked for (or in any). */
async function assertReads(tx: Tx, ctx: AuthContext, unitId: string | null): Promise<{ central: boolean; local: boolean }> {
  const central = await can(tx, ctx, CENTRAL, { unitId: null, access: 'read' });
  const local = await can(tx, ctx, LOCAL, { unitId: unitId ?? 'ANY', access: 'read' });
  if (!central && !local) await authorize(tx, ctx, LOCAL, { unitId: unitId ?? 'ANY', access: 'read' });
  return { central, local };
}

/**
 * Rule X-18: the hotels whose own values, and whose use of a value, a reader gets: every hotel for who keeps
 * the central lists, otherwise the hotels where they keep the hotel's lists. Never every hotel the reader
 * holds some role in (review 04, F-14).
 */
interface Reach {
  all: boolean;
  unitIds: string[];
}
const reachOf = (ctx: AuthContext): Reach => (holdsGroupRight(ctx, CENTRAL) ? { all: true, unitIds: [] } : unitsWhere(ctx, LOCAL));
const localsIn = (reach: Reach) => (reach.all ? { unitId: { not: null } } : { unitId: { in: reach.unitIds } });
const within = (reach: Reach, unitId: string | null) => unitId === null || reach.all || reach.unitIds.includes(unitId);

/** MD-9: how many records carry each value, per place of use, in the hotels of the reader's reach. */
async function usedCounts(
  tx: Tx,
  list: MasterListDef,
  ids: readonly string[],
  reach: Reach,
): Promise<Map<string, { noun: string; count: number }[]>> {
  const result = new Map<string, { noun: string; count: number }[]>();
  if (ids.length === 0) return result;
  for (const use of list.uses) {
    const rows = await tx.$queryRaw<{ id: string; n: number }[]>(
      Prisma.sql`SELECT ${Prisma.raw(use.column)}::text AS id, count(*)::int AS n FROM ${Prisma.raw(use.table)}
                  WHERE ${Prisma.raw(use.column)} = ANY(${[...ids]}::uuid[])
                    ${
                      reach.all
                        ? Prisma.empty
                        : use.hotelThroughEmployee
                          ? Prisma.sql`AND EXISTS (SELECT 1 FROM employee_units eu WHERE eu.employee_id = ${Prisma.raw(use.table)}.employee_id AND eu.unit_id = ANY(${reach.unitIds}::uuid[]))`
                          : Prisma.sql`AND unit_id = ANY(${reach.unitIds}::uuid[])`
                    }
                  GROUP BY 1`,
    );
    for (const row of rows) result.set(row.id, [...(result.get(row.id) ?? []), { noun: use.noun, count: row.n }]);
  }
  return result;
}

function rowOf(
  value: Loaded,
  uses: { noun: string; count: number }[] | undefined,
  may: MasterValueRow['may'],
  reach: Reach,
): MasterValueRow {
  return {
    id: value.id,
    listKey: value.listKey,
    label: value.label,
    labelEn: english(value.labels),
    synonyms: value.synonyms,
    origin: value.unitId ? 'LOCAL' : 'CENTRAL',
    unit: value.unit,
    centralMapping: value.centralMapping,
    mappedLocals: value.mappedLocals
      .filter((local) => within(reach, local.unitId))
      .map((local) => ({
        id: local.id,
        label: local.label,
        active: local.active,
        unitShortName: local.unit?.shortName ?? '',
      })),
    reviewStatus: value.reviewStatus,
    reviewNote: value.reviewNote,
    active: value.active,
    deactivatedAt: value.deactivatedAt?.toISOString() ?? null,
    replacedBy: value.replacedBy,
    used: (uses ?? []).reduce((sum, use) => sum + use.count, 0),
    version: value.version,
    may,
  };
}

async function mayOn(
  rights: Rights,
  value: { unitId: string | null; reviewStatus: string; active: boolean },
): Promise<MasterValueRow['may']> {
  return {
    edit: value.unitId ? await rights.localIn(value.unitId) : rights.central,
    review: rights.central && value.unitId !== null && value.reviewStatus === 'PENDING' && value.active,
  };
}

// ── Reading ──────────────────────────────────────────────────────────────────

/** SA-08, ADM-79: the catalogue of lists, with how many values each holds for the reader. */
export async function listMasterLists(ctx: AuthContext, unitId: string | null = null): Promise<MasterListsView> {
  return withScope(scopeOf(ctx), async (tx) => {
    const may = await assertReads(tx, ctx, unitId);
    const grouped = await tx.masterValue.groupBy({
      by: ['listKey', 'reviewStatus', 'active'],
      where: { OR: [{ unitId: null }, unitId ? { unitId } : localsIn(reachOf(ctx))] },
      _count: { _all: true },
    });
    return {
      lists: MASTER_LISTS.map((list) => {
        if (list.storage !== 'GENERIC') return listRow(list, null);
        const mine = grouped.filter((group) => group.listKey === list.key);
        return listRow(list, {
          values: mine.filter((group) => group.active).reduce((sum, group) => sum + group._count._all, 0),
          toReview: mine
            .filter((group) => group.active && group.reviewStatus === 'PENDING')
            .reduce((sum, group) => sum + group._count._all, 0),
        });
      }),
      may,
    };
  });
}

/** LS-1: what the list of values can be sorted by. */
export const MASTER_VALUE_SORTS = ['name', 'status', 'origin'] as const;
export type MasterValueSort = (typeof MASTER_VALUE_SORTS)[number];
export const MASTER_VALUE_STATUSES = ['active', 'deactivated', 'to-review'] as const;
export type MasterValueStatus = (typeof MASTER_VALUE_STATUSES)[number];

export interface MasterValueQuery {
  /** Central values and this hotel's own; without it, central values and the local ones of every hotel the reader sees. */
  unitId?: string | null;
  status?: MasterValueStatus | null;
  q?: string | null;
  sort?: string | null;
  page?: number;
  limit?: number;
}

function orderOf(sort: Sort<MasterValueSort>) {
  const way = sort.desc ? ('desc' as const) : ('asc' as const);
  const byName = [{ label: way }, { id: way }];
  if (sort.key === 'status') return [{ active: sort.desc ? ('asc' as const) : ('desc' as const) }, { reviewStatus: way }, ...byName];
  if (sort.key === 'origin') return [{ isLocal: way }, ...byName];
  return byName;
}

/** SA-08, ADM-79: the values of one list. */
export async function listMasterValues(ctx: AuthContext, listKey: string, query: MasterValueQuery = {}): Promise<MasterValueList> {
  const list = genericList(listKey);
  const asked = pageRequest(query);
  const { limit } = asked;
  const sort = sortOf(query.sort, MASTER_VALUE_SORTS, { key: 'name', desc: false });
  const unitId = query.unitId ?? null;
  if (unitId && !isUuid(unitId)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    await assertReads(tx, ctx, unitId);
    const rights = await rightsOf(tx, ctx, 'write');
    const reach = reachOf(ctx);
    const inReach = { listKey, OR: [{ unitId: null }, unitId ? { unitId } : localsIn(reach)] };
    const conditions: Record<string, unknown>[] = [inReach];
    if (query.status === 'active') conditions.push({ active: true });
    if (query.status === 'deactivated') conditions.push({ active: false });
    if (query.status === 'to-review') conditions.push({ active: true, reviewStatus: 'PENDING' });
    const q = likeText((query.q ?? '').trim());
    if (q) conditions.push({ OR: [{ label: { contains: q, mode: 'insensitive' } }, { synonyms: { has: (query.q ?? '').trim() } }] });
    const where = { AND: conditions };
    const total = await tx.masterValue.count({ where });
    const page = pageWithin(asked.page, limit, total);
    const values = await tx.masterValue.findMany({ where, include, orderBy: orderOf(sort), skip: (page - 1) * limit, take: limit });
    const uses = await usedCounts(
      tx,
      list,
      values.map((value) => value.id),
      reach,
    );
    const items: MasterValueRow[] = [];
    for (const value of values) items.push(rowOf(value, uses.get(value.id), await mayOn(rights, value), reach));
    const grouped = await tx.masterValue.groupBy({ by: ['active', 'reviewStatus'], where: inReach, _count: { _all: true } });
    const count = (test: (group: (typeof grouped)[number]) => boolean) =>
      grouped.filter(test).reduce((sum, group) => sum + group._count._all, 0);
    return {
      list: listRow(list, null),
      unitId,
      items,
      pagination: { page, limit, total },
      sort: sortText(sort),
      counts: {
        active: count((group) => group.active),
        deactivated: count((group) => !group.active),
        toReview: count((group) => group.active && group.reviewStatus === 'PENDING'),
      },
      may: { central: rights.central, local: unitId ? await rights.localIn(unitId) : false },
    };
  });
}

/** The value if the reader may see it (central, or of one of their hotels): row-level security decides. */
async function loadVisible(tx: Tx, id: string): Promise<Loaded> {
  if (!isUuid(id)) throw notFound();
  const value = await tx.masterValue.findUnique({ where: { id }, include });
  if (!value) throw notFound();
  return value;
}

async function detailOf(tx: Tx, ctx: AuthContext, value: Loaded): Promise<MasterValueDetail> {
  const list = genericList(value.listKey);
  const reach = reachOf(ctx);
  const uses = (await usedCounts(tx, list, [value.id], reach)).get(value.id) ?? [];
  const rights = await rightsOf(tx, ctx, 'write');
  return {
    ...rowOf(value, uses, await mayOn(rights, value), reach),
    usedIn: uses,
  };
}

/** One value with where it is used (its history is the History panel, slice 2d). */
export async function getMasterValue(ctx: AuthContext, id: string): Promise<MasterValueDetail> {
  return withScope(scopeOf(ctx), async (tx) => {
    const value = await loadVisible(tx, id);
    // X-18: a hotel's own value exists for who keeps that hotel's lists (or the central ones); for anyone
    // else it does not exist, whatever role they hold in that hotel.
    // Someone who keeps no lists anywhere lacks the right (403); someone who keeps another hotel's is told
    // that this value does not exist (404).
    await assertReads(tx, ctx, null);
    if (!within(reachOf(ctx), value.unitId)) throw notFound();
    return detailOf(tx, ctx, value);
  });
}

// ── Names ────────────────────────────────────────────────────────────────────

/** MD-2: the code is made from the name once: lower case, umlauts written out, everything else a hyphen. */
function codeFrom(label: string): string {
  const plain = label
    .trim()
    .toLowerCase()
    .replaceAll('ä', 'ae')
    .replaceAll('ö', 'oe')
    .replaceAll('ü', 'ue')
    .replaceAll('ß', 'ss')
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
    .replace(/-+$/g, '');
  return plain || 'value';
}

async function freeCode(tx: Tx, listKey: string, unitId: string | null, label: string): Promise<string> {
  const base = codeFrom(label);
  const taken = new Set(
    (await tx.masterValue.findMany({ where: { listKey, unitId, code: { startsWith: base } }, select: { code: true } })).map((v) => v.code),
  );
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

function cleanSynonyms(input: readonly string[] | undefined, label: string): string[] {
  const seen = new Set([fold(label)]);
  const result: string[] = [];
  for (const raw of input ?? []) {
    const synonym = raw.trim();
    if (!synonym || seen.has(fold(synonym))) continue;
    seen.add(fold(synonym));
    result.push(synonym);
  }
  return result;
}

/**
 * MD-2, MD-4: the names a value would carry (its name, English name and synonyms) against the list,
 * read under the list's lock. A central name may not repeat another central name or synonym, nor the
 * name of an active local value (review that one instead). A local name may not repeat a name of its
 * own hotel, nor a central name or synonym: the hotel then uses the central value.
 */
async function assertNamesFree(
  tx: Tx,
  value: { id: string; listKey: string; unitId: string | null },
  names: { label: string; labelEn: string | null; synonyms: readonly string[] },
): Promise<void> {
  const others = await tx.masterValue.findMany({
    where: {
      listKey: value.listKey,
      id: { not: value.id },
      OR: [{ unitId: null }, ...(value.unitId ? [{ unitId: value.unitId }] : [{ unitId: { not: null }, active: true }])],
    },
    select: { id: true, unitId: true, label: true, labels: true, synonyms: true },
    // Central values first: when a name is both a central value's and an old one of the hotel's own, the
    // answer is always "use the central value" (it did depend on the order the rows came in).
    orderBy: [{ unitId: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
  });
  const mine = [
    { field: 'label', text: names.label },
    ...(names.labelEn ? [{ field: 'labelEn', text: names.labelEn }] : []),
    ...names.synonyms.map((text) => ({ field: 'synonyms', text })),
  ];
  for (const { field, text } of mine) {
    const wanted = fold(text);
    for (const other of others) {
      const otherNames = [other.label, english(other.labels), ...(other.unitId ? [] : other.synonyms)]
        .filter((n): n is string => Boolean(n))
        .map(fold);
      if (!otherNames.includes(wanted)) continue;
      if (value.unitId && !other.unitId) throw synonymOfCentral({ id: other.id, label: other.label });
      if (!value.unitId && other.unitId) throw nameTaken(field, 'local');
      // The same name in English only is no clash between two values of one place: German names decide.
      if (fold(other.label) === wanted || field !== 'labelEn') throw nameTaken(field);
    }
  }
}

/** A central value of the list that is in use: what a local value is mapped to, or what replaces a central one. */
async function centralTarget(
  tx: Tx,
  listKey: string,
  id: string,
  field: string,
): Promise<{ id: string; label: string; synonyms: string[]; version: number }> {
  const target = isUuid(id)
    ? await tx.masterValue.findUnique({
        where: { id },
        select: { id: true, listKey: true, unitId: true, active: true, label: true, synonyms: true, version: true },
      })
    : null;
  if (!target || target.listKey !== listKey || target.unitId !== null)
    throw validation(field, 'not_central', 'Not a central value of this list');
  if (!target.active) throw validation(field, 'not_active', 'This value is deactivated');
  return target;
}

/** The database's last word (two requests at the same moment), as the answer the check would have given. */
function fromDatabase(error: unknown): never {
  if (isUniqueViolation(error)) throw nameTaken();
  if (raisedByDatabase(error, 'MASTER_VALUE_SYNONYM_OF_CENTRAL'))
    throw new AppError('SYNONYM_OF_CENTRAL', 409, 'A central value has this name.', [
      { field: 'label', code: 'central', message: 'Central value' },
    ]);
  throw error;
}

async function audit(
  tx: Tx,
  ctx: AuthContext,
  value: { id: string; unitId: string | null },
  action: 'CREATE' | 'UPDATE' | 'STATUS_CHANGE' | 'APPROVE',
  changes: { field: string; old: unknown; new: unknown }[],
  reason?: string,
): Promise<void> {
  await writeAudit(tx, actorOf(ctx, value.unitId), {
    unitId: value.unitId,
    module: 'admin',
    entityType: 'MasterValue',
    entityId: value.id,
    action,
    changes,
    ...(reason ? { reason } : {}),
  });
}

// ── Adding and changing ──────────────────────────────────────────────────────

export interface CreateMasterValueInput {
  listKey: string;
  label: string;
  labelEn?: string | null;
  synonyms?: string[];
  /** A hotel: the value is that hotel's own. Empty: a central value. */
  unitId?: string | null;
  centralMappingId?: string | null;
}

/** "Add value" (MD-1 to MD-4). The same request sent twice returns the value. */
export async function createMasterValue(ctx: AuthContext, id: string, input: CreateMasterValueInput): Promise<MasterValueDetail> {
  const list = genericList(input.listKey);
  const unitId = input.unitId ?? null;
  const label = input.label.trim();
  const labelEn = input.labelEn?.trim() || null;
  return withScope(scopeOf(ctx), async (tx) => {
    if (unitId) {
      // MD-10: a hotel's own value belongs to a hotel; Central keeps the central values.
      await authorize(tx, ctx, LOCAL, { unitId, access: 'write', hotelOnly: true });
      if (!list.allowsLocal) throw localNotAllowed();
      if (!input.centralMappingId) throw mappingRequired();
      if ((input.synonyms ?? []).length > 0) throw validation('synonyms', 'central_only', 'Synonyms are kept on central values');
    } else {
      await authorize(tx, ctx, CENTRAL, { unitId: null, access: 'write' });
      if (input.centralMappingId) throw validation('centralMappingId', 'local_only', 'Only a local value is mapped');
    }
    await lockMasterList(tx, list.key);
    const existing = await tx.masterValue.findUnique({ where: { id }, include });
    if (existing) return detailOf(tx, ctx, existing);
    if (unitId && input.centralMappingId) await centralTarget(tx, list.key, input.centralMappingId, 'centralMappingId');
    const synonyms = cleanSynonyms(input.synonyms, label);
    await assertNamesFree(tx, { id, listKey: list.key, unitId }, { label, labelEn, synonyms });
    const last = await tx.masterValue.aggregate({ where: { listKey: list.key, unitId }, _max: { sortOrder: true } });
    const reviewStatus = unitId && list.reviewLocal ? ('PENDING' as const) : ('NOT_REQUIRED' as const);
    await tx.masterValue.create({
      data: {
        id,
        listKey: list.key,
        unitId,
        code: await freeCode(tx, list.key, unitId, label),
        label,
        labels: labelEn ? { en: labelEn } : {},
        synonyms,
        isLocal: unitId !== null,
        centralMappingId: unitId ? (input.centralMappingId ?? null) : null,
        reviewStatus,
        sortOrder: (last._max.sortOrder ?? 0) + 10,
        createdById: ctx.principal.userId,
        updatedById: ctx.principal.userId,
      },
    });
    await audit(tx, ctx, { id, unitId }, 'CREATE', [
      { field: 'list', old: null, new: list.key },
      { field: 'label', old: null, new: label },
      ...(labelEn ? [{ field: 'labelEn', old: null, new: labelEn }] : []),
      ...(synonyms.length ? [{ field: 'synonyms', old: null, new: synonyms }] : []),
      ...(unitId ? [{ field: 'centralMappingId', old: null, new: input.centralMappingId }] : []),
    ]);
    // AP-1 (slice 2e): a local value that waits for its review is in My Approvals of who reviews.
    if (reviewStatus === 'PENDING') await openApproval(tx, ctx, { source: 'masterdata.local-value', unitId, entityId: id, summary: label });
    return detailOf(tx, ctx, await loadVisible(tx, id));
  }).catch(async (error: unknown) => {
    // The same id sent twice at the same moment: the second finds the first's row.
    if (isUniqueViolation(error)) {
      const made = await withScope(scopeOf(ctx), async (tx) => {
        const value = await tx.masterValue.findUnique({ where: { id }, include });
        return value ? detailOf(tx, ctx, value) : null;
      });
      if (made) return made;
    }
    return fromDatabase(error);
  });
}

/** Lock the list, read the value again, check the right for its place and the version (MD-8). */
async function forChange(
  tx: Tx,
  ctx: AuthContext,
  id: string,
  /** null: the caller checks the version itself (the review answers "already decided" first). */
  version: number | null,
  right: 'own' | 'central' = 'own',
): Promise<{ value: Loaded; list: MasterListDef }> {
  const seen = await loadVisible(tx, id);
  const list = genericList(seen.listKey);
  if (right === 'central' || !seen.unitId) await authorize(tx, ctx, CENTRAL, { unitId: null, access: 'write' });
  else await authorize(tx, ctx, LOCAL, { unitId: seen.unitId, access: 'write' });
  await lockMasterList(tx, list.key);
  const value = await loadVisible(tx, id);
  if (version !== null && value.version !== version) throw versionConflict();
  return { value, list };
}

export interface UpdateMasterValueInput {
  version: number;
  label?: string;
  labelEn?: string | null;
  synonyms?: string[];
  sortOrder?: number;
  centralMappingId?: string;
}

/** Rename, English name, synonyms, order, mapping. Only the fields sent change (K-6). */
export async function updateMasterValue(ctx: AuthContext, id: string, input: UpdateMasterValueInput): Promise<MasterValueDetail> {
  return withScope(scopeOf(ctx), async (tx) => {
    const { value, list } = await forChange(tx, ctx, id, input.version);
    // MD-10 (review 04, F-23): a value that is out of use (deactivated, or merged into a central one) keeps
    // what it was; it is brought back first, and a merged one stays as the record of the merge.
    // Review 05, F-38: one change is open to a hotel's own value that is out of use and was not merged: a new
    // central value, when the one it counted as was switched off, so it can be brought back afterwards.
    const remapOnly =
      !value.active &&
      value.unitId !== null &&
      value.reviewStatus !== 'MERGED' &&
      input.centralMappingId !== undefined &&
      input.label === undefined &&
      input.labelEn === undefined &&
      input.synonyms === undefined &&
      input.sortOrder === undefined;
    if (!value.active && !remapOnly) throw invalidState('This value is out of use. Bring it back before changing it.');
    const label = input.label === undefined ? value.label : input.label.trim();
    const labelEn = input.labelEn === undefined ? english(value.labels) : input.labelEn?.trim() || null;
    if (input.synonyms !== undefined && value.unitId && input.synonyms.length > 0)
      throw validation('synonyms', 'central_only', 'Synonyms are kept on central values');
    const synonyms = input.synonyms === undefined ? cleanSynonyms(value.synonyms, label) : cleanSynonyms(input.synonyms, label);
    if (input.centralMappingId !== undefined) {
      if (!value.unitId) throw validation('centralMappingId', 'local_only', 'Only a local value is mapped');
      await centralTarget(tx, list.key, input.centralMappingId, 'centralMappingId');
    }
    await assertNamesFree(tx, value, { label, labelEn, synonyms });
    const before = {
      label: value.label,
      labelEn: english(value.labels),
      synonyms: value.synonyms,
      sortOrder: value.sortOrder,
      centralMappingId: value.centralMappingId,
    };
    const after = {
      label,
      labelEn,
      synonyms,
      sortOrder: input.sortOrder ?? value.sortOrder,
      centralMappingId: input.centralMappingId ?? value.centralMappingId,
    };
    const changes = diffChanges(before, after);
    if (changes.length === 0) return detailOf(tx, ctx, value);
    await tx.masterValue.update({
      where: { id },
      data: {
        label,
        labels: labelEn ? { en: labelEn } : {},
        synonyms,
        sortOrder: after.sortOrder,
        centralMappingId: after.centralMappingId,
        updatedById: ctx.principal.userId,
        version: { increment: 1 },
      },
    });
    await audit(tx, ctx, value, 'UPDATE', changes);
    if (label !== value.label && value.reviewStatus === 'PENDING')
      await renameApproval(tx, { entityType: 'MasterValue', entityId: id, summary: label });
    return detailOf(tx, ctx, await loadVisible(tx, id));
  }).catch(fromDatabase);
}

/**
 * "Deactivate value" (MD-5, MD-6): not offered for new records, kept on old ones. A replacement is an
 * active value of the same list the place may use. A central value that hotels' local values belong to
 * needs one: those values are mapped to it from then on.
 */
export async function deactivateMasterValue(
  ctx: AuthContext,
  id: string,
  input: { version: number; replacedById?: string | null },
): Promise<MasterValueDetail> {
  return withScope(scopeOf(ctx), async (tx) => {
    const { value, list } = await forChange(tx, ctx, id, input.version);
    if (!value.active) throw invalidState('This value is deactivated already.');
    let replacedById: string | null = null;
    if (input.replacedById) {
      if (input.replacedById === id) throw validation('replacedById', 'same', 'A value cannot replace itself');
      const target = isUuid(input.replacedById)
        ? await tx.masterValue.findUnique({
            where: { id: input.replacedById },
            select: { id: true, listKey: true, unitId: true, active: true },
          })
        : null;
      const usable = target && target.listKey === list.key && (target.unitId === null || target.unitId === value.unitId);
      if (!usable) throw validation('replacedById', 'not_in_list', 'Not a value of this list');
      if (!target.active) throw validation('replacedById', 'not_active', 'This value is deactivated');
      replacedById = target.id;
    }
    const activeLocals = value.mappedLocals.filter((local) => local.active);
    if (!value.unitId && value.mappedLocals.length > 0) {
      const target = replacedById ? await tx.masterValue.findUnique({ where: { id: replacedById }, select: { unitId: true } }) : null;
      if (activeLocals.length > 0 && target?.unitId !== null) throw hasMappings(activeLocals.length);
      // The hotels' values belong to the replacement from now on; each is written in its own hotel's name.
      if (replacedById && target?.unitId === null)
        await tx.masterValue.updateMany({
          where: { centralMappingId: id },
          data: { centralMappingId: replacedById, version: { increment: 1 } },
        });
    }
    await tx.masterValue.update({
      where: { id },
      data: {
        active: false,
        deactivatedAt: ctx.now,
        deactivatedById: ctx.principal.userId,
        replacedById,
        updatedById: ctx.principal.userId,
        version: { increment: 1 },
      },
    });
    await audit(tx, ctx, value, 'STATUS_CHANGE', [
      { field: 'active', old: true, new: false },
      ...(replacedById ? [{ field: 'replacedById', old: null, new: replacedById }] : []),
    ]);
    // AP-4: a value deactivated while it waits no longer needs a review.
    if (value.reviewStatus === 'PENDING') await cancelApproval(tx, ctx, { entityType: 'MasterValue', entityId: id, reason: 'deactivated' });
    return detailOf(tx, ctx, await loadVisible(tx, id));
  }).catch(fromDatabase);
}

/** "Reactivate": offered for new records again. Its name must still be free. */
export async function reactivateMasterValue(ctx: AuthContext, id: string, input: { version: number }): Promise<MasterValueDetail> {
  return withScope(scopeOf(ctx), async (tx) => {
    const { value, list } = await forChange(tx, ctx, id, input.version);
    if (value.active) throw invalidState('This value is active already.');
    // MD-10: a merged value stays out of use (its records carry the central value now), and a hotel's value
    // comes back only onto a central value that is in use.
    if (value.reviewStatus === 'MERGED') throw invalidState('This value was merged into a central value.');
    if (value.unitId && value.centralMappingId) await centralTarget(tx, list.key, value.centralMappingId, 'centralMappingId');
    await assertNamesFree(tx, value, { label: value.label, labelEn: english(value.labels), synonyms: value.synonyms });
    await tx.masterValue.update({
      where: { id },
      data: {
        active: true,
        deactivatedAt: null,
        deactivatedById: null,
        replacedById: null,
        updatedById: ctx.principal.userId,
        version: { increment: 1 },
      },
    });
    await audit(tx, ctx, value, 'STATUS_CHANGE', [{ field: 'active', old: false, new: true }]);
    // Active again and still not reviewed: it waits in My Approvals again.
    if (value.unitId && value.reviewStatus === 'PENDING')
      await openApproval(tx, ctx, { source: 'masterdata.local-value', unitId: value.unitId, entityId: id, summary: value.label });
    return detailOf(tx, ctx, await loadVisible(tx, id));
  }).catch(fromDatabase);
}

export interface ReviewMasterValueInput {
  version: number;
  outcome: MasterReviewOutcome;
  /** For MERGE: the central value the records move to. Defaults to the value's mapping. */
  mergeIntoId?: string | null;
  note: string;
}

/**
 * MD-7: Central decides on a hotel's local value, with a reason. Merge: its records move to a central
 * value, its name becomes that value's synonym, and it is deactivated. Keep local: it stays the hotel's.
 * Adopt: it becomes a central value, and the hotel's records keep it.
 */
export async function reviewMasterValue(ctx: AuthContext, id: string, input: ReviewMasterValueInput): Promise<MasterValueDetail> {
  const note = input.note.trim();
  return withScope(scopeOf(ctx), async (tx) => {
    const { value, list } = await forChange(tx, ctx, id, null, 'central');
    // AP-3: two reviews at once: the second waited for the list's lock and finds the first's decision.
    if (value.reviewStatus === 'MERGED' || value.reviewStatus === 'KEPT_LOCAL' || value.reviewStatus === 'ADOPTED') throw alreadyDecided();
    if (value.version !== input.version) throw versionConflict();
    if (!value.unitId || value.reviewStatus !== 'PENDING' || !value.active) throw invalidState('This value is not waiting for a review.');
    if (!note) throw validation('note', 'required', 'Required');
    let mergedInto: string | null = null;
    const reviewed = { reviewedAt: ctx.now, reviewedById: ctx.principal.userId, reviewNote: note, updatedById: ctx.principal.userId };
    if (input.outcome === 'KEEP_LOCAL') {
      await tx.masterValue.update({ where: { id }, data: { ...reviewed, reviewStatus: 'KEPT_LOCAL', version: { increment: 1 } } });
    } else if (input.outcome === 'MERGE') {
      const target = await centralTarget(tx, list.key, input.mergeIntoId ?? value.centralMappingId ?? '', 'mergeIntoId');
      mergedInto = target.label;
      // Review 06, F-07 (decision 5): a document type is not merged into one of another sensitivity or
      // personnel mark while records use it: the merge would change which documents are warnings or
      // internal without anyone with the warning right deciding it.
      if (list.key === 'document-type') {
        const own = await tx.documentType.findUnique({ where: { valueId: id }, select: { sensitivity: true, personnel: true } });
        const theirs = await tx.documentType.findUnique({ where: { valueId: target.id }, select: { sensitivity: true, personnel: true } });
        if (
          (own?.sensitivity ?? 'NORMAL') !== (theirs?.sensitivity ?? 'NORMAL') ||
          (own?.personnel ?? false) !== (theirs?.personnel ?? false)
        ) {
          let used = 0;
          for (const use of list.uses) {
            const [row] = await tx.$queryRaw<Array<{ n: number }>>(
              Prisma.sql`SELECT count(*)::int AS n FROM ${Prisma.raw(use.table)} WHERE ${Prisma.raw(use.column)} = ${id}::uuid`,
            );
            used += row?.n ?? 0;
          }
          if (used > 0)
            throw new AppError('INVALID_STATE', 409, 'Records use this type; the type to merge into is protected differently.', [
              { field: 'mergeIntoId', code: 'other_sensitivity', message: String(used) },
            ]);
        }
      }
      // MD-9: the records that carried the local value carry the central one from now on.
      for (const use of list.uses)
        await tx.$executeRaw(
          Prisma.sql`UPDATE ${Prisma.raw(use.table)} SET ${Prisma.raw(use.column)} = ${target.id}::uuid WHERE ${Prisma.raw(use.column)} = ${id}::uuid`,
        );
      // The local value first: once its name is a synonym of the central value, it must be out of use.
      await tx.masterValue.update({
        where: { id },
        data: {
          ...reviewed,
          reviewStatus: 'MERGED',
          active: false,
          deactivatedAt: ctx.now,
          deactivatedById: ctx.principal.userId,
          centralMappingId: target.id,
          replacedById: target.id,
          version: { increment: 1 },
        },
      });
      // The hotel's word for it stays findable: it becomes a synonym of the central value.
      // MD-10: not while another hotel still uses the word as a value of its own: a local name may not repeat
      // a central name or synonym (MD-4), so that value could no longer be changed. The word is added when
      // the last hotel's value is merged.
      const known = [target.label, ...target.synonyms].map(fold);
      const elsewhere = await tx.masterValue.findMany({
        where: { listKey: list.key, unitId: { not: null }, active: true, id: { not: id } },
        select: { label: true },
      });
      const usedElsewhere = elsewhere.some((other) => fold(other.label) === fold(value.label));
      if (!known.includes(fold(value.label)) && !usedElsewhere) {
        const synonyms = [...target.synonyms, value.label];
        await tx.masterValue.update({
          where: { id: target.id },
          data: { synonyms, updatedById: ctx.principal.userId, version: { increment: 1 } },
        });
        await audit(tx, ctx, { id: target.id, unitId: null }, 'UPDATE', [{ field: 'synonyms', old: target.synonyms, new: synonyms }], note);
      }
    } else {
      // Adopted: a central value from now on. Its name must be free among the central values.
      await assertNamesFree(
        tx,
        { id, listKey: list.key, unitId: null },
        { label: value.label, labelEn: english(value.labels), synonyms: [] },
      );
      await tx.masterValue.update({
        where: { id },
        data: {
          ...reviewed,
          reviewStatus: 'ADOPTED',
          unitId: null,
          isLocal: false,
          centralMappingId: null,
          code: await freeCode(tx, list.key, null, value.label),
          version: { increment: 1 },
        },
      });
    }
    // Written in the hotel's name, so the hotel reads the decision and its reason in the value's history.
    await audit(
      tx,
      ctx,
      value,
      'APPROVE',
      [
        {
          field: 'reviewStatus',
          old: 'PENDING',
          new: input.outcome === 'MERGE' ? 'MERGED' : input.outcome === 'KEEP_LOCAL' ? 'KEPT_LOCAL' : 'ADOPTED',
        },
      ],
      note,
    );
    // AP-1: the request in My Approvals is closed with the review's word for it.
    await closeApproval(tx, ctx, {
      entityType: 'MasterValue',
      entityId: id,
      status: 'APPROVED',
      outcome: input.outcome === 'MERGE' ? 'MERGED' : input.outcome === 'KEEP_LOCAL' ? 'KEPT_LOCAL' : 'ADOPTED',
      reason: note,
    });
    // The hotel is told how Central decided (2a D-9, slice 2b): its master data admins and whoever added it.
    const hotel = value.unitId as string;
    // One key for both calls: someone who is both an admin and the one who added it is told once.
    const tell = {
      recordType: 'MasterValue' as const,
      recordId: id,
      unitId: hotel,
      actorUserId: ctx.principal.userId,
      dedupeKey: `masterdata.value.reviewed:${id}:${ctx.now.toISOString()}`,
    };
    const params = { label: value.label, outcome: input.outcome, target: mergedInto, note };
    await notify(tx, { ...tell, event: 'masterdata.value.reviewed', recipients: { holders: { right: LOCAL, unitId: hotel } }, params });
    if (value.createdById)
      await notify(tx, {
        ...tell,
        event: 'masterdata.value.reviewed',
        recipients: { users: [value.createdById] },
        params,
      });
    return detailOf(tx, ctx, await loadVisible(tx, id));
  }).catch(fromDatabase);
}

// ── Picking a value on a record (COM-30) ─────────────────────────────────────

export interface PickedValue {
  id: string;
  label: string;
  labelEn: string | null;
  local: boolean;
  toReview: boolean;
}

/**
 * PK-1: the values a record of one hotel can take: the active central values and that hotel's own
 * active ones, searched and paged on the server. Anyone with a role in the hotel may read them: they
 * are the words on the forms.
 */
export async function pickMasterValues(
  ctx: AuthContext,
  query: { listKey: string; unitId: string; q?: string | null; cursor?: string | null; limit?: number },
): Promise<{ items: PickedValue[]; nextCursor: string | null; hiddenDeactivated: number }> {
  const list = genericList(query.listKey);
  if (!isUuid(query.unitId) || !ctx.grants.unitIds.includes(query.unitId)) throw notFound();
  const limit = Math.min(Math.max(query.limit ?? 20, 1), 50);
  const skip = /^\d{1,6}$/.test(query.cursor ?? '') ? Number(query.cursor) : 0;
  const text = (query.q ?? '').trim();
  return withScope(scopeOf(ctx), async (tx) => {
    const inReach = { listKey: list.key, OR: [{ unitId: null }, { unitId: query.unitId }] };
    const matches = text
      ? { OR: [{ label: { contains: likeText(text), mode: 'insensitive' as const } }, { synonyms: { has: text } }] }
      : {};
    const rows = await tx.masterValue.findMany({
      where: { AND: [inReach, { active: true }, matches] },
      orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }, { id: 'asc' }],
      skip,
      take: limit + 1,
      select: { id: true, label: true, labels: true, unitId: true, reviewStatus: true },
    });
    return {
      items: rows.slice(0, limit).map((row) => ({
        id: row.id,
        label: row.label,
        labelEn: english(row.labels),
        local: row.unitId !== null,
        toReview: row.reviewStatus === 'PENDING',
      })),
      nextCursor: rows.length > limit ? String(skip + limit) : null,
      hiddenDeactivated: await tx.masterValue.count({ where: { AND: [inReach, { active: false }] } }),
    };
  });
}

/**
 * For a module that stores a value on a record (E-10): the value must be active and usable in the hotel
 * (a central value, or the hotel's own). Takes the list's lock shared first, so the choice does not pass
 * a merge of that value. Returns the value's name, for the record's history.
 */
export async function assertValueUsable(tx: Tx, listKey: string, unitId: string, valueId: string, field: string): Promise<string> {
  await lockMasterList(tx, listKey, 'shared');
  const value = isUuid(valueId)
    ? await tx.masterValue.findUnique({ where: { id: valueId }, select: { listKey: true, unitId: true, active: true, label: true } })
    : null;
  if (!value || value.listKey !== listKey || (value.unitId !== null && value.unitId !== unitId))
    throw validation(field, 'not_in_list', 'Not a value of this list for this hotel');
  if (!value.active) throw validation(field, 'not_active', 'This value is deactivated');
  return value.label;
}
