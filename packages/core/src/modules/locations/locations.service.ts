// Apartments and areas (build step 4; docs/plans/locations.md, rules LC-1 to LC-7). Each hotel keeps its
// apartments and general areas (TECH-14) with `admin.locations_manage`; technicians read and write the
// internal notes (TECH-15); a responsible person and department can be set (OQ-125); later modules pick a
// location (OPS-42). Deactivated, never deleted (PLAT-63). Apartments are entered in the portal until the
// Clock PMS link (decision 1); once linked, the fields from Clock PMS change only through it (LC-4).
import { isUniqueViolation, raisedByDatabase, violatedConstraint } from '../../db/conflicts';
import { withScope, type Tx } from '../../db/scope';
import { writeAudit } from '../../platform/audit/audit.service';
import { AppError } from '../../platform/errors';
import { decodeNameCursor, encodeNameCursor, isUuid, likeText, pickLimit, type PickPage, type PickQuery } from '../../platform/lists';
import { assertValueUsable } from '../../platform/masterdata/masterdata.service';
import { sameIdAgain } from '../../platform/same-id';
import { authorize, can } from '../../platform/rights/engine/authorize';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';

const MANAGE = 'admin.locations_manage';
const TECHNICIAN = 'technology.ticket_work';
const AREA_TYPES = 'area-type';

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const readOnly = () => new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);
const conflict = () => new AppError('VERSION_CONFLICT', 409, 'Someone else changed this in the meantime. Please reload.');
const taken = (field: 'number' | 'name') =>
  new AppError(
    'LOCATION_NUMBER_TAKEN',
    409,
    field === 'number' ? 'This apartment number exists in the hotel.' : 'An area of this name exists in the hotel.',
    [{ field, code: 'taken', message: 'Taken' }],
  );

export type LocationKind = 'APARTMENT' | 'AREA';

export interface LocationRow {
  id: string;
  unitId: string;
  kind: LocationKind;
  number: string | null;
  name: string;
  floorLabel: string | null;
  floorOrder: number | null;
  apartmentCategory: string | null;
  areaType: { id: string; label: string; labelEn: string | null } | null;
  source: 'PORTAL' | 'PMS';
  /** The status reference from Clock PMS (step 11); null until then. */
  pmsStatus: string | null;
  responsible: { userId: string; name: string } | null;
  responsibleDepartment: { id: string; name: string } | null;
  active: boolean;
  /** The pinned note shown on the list (the newest pinned one). */
  pinnedNote: string | null;
  notes: number;
  version: number;
}

export interface LocationNoteView {
  id: string;
  body: string;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
  author: string | null;
  version: number;
}

export interface LocationDetail extends LocationRow {
  noteList: LocationNoteView[];
  may: { manage: boolean; notes: boolean };
}

export interface LocationList {
  unitId: string;
  items: LocationRow[];
  may: { manage: boolean };
}

const english = (labels: unknown): string | null => {
  const value = (labels as { en?: unknown } | null)?.en;
  return typeof value === 'string' && value.trim() ? value : null;
};

const rowSelect = {
  id: true,
  unitId: true,
  kind: true,
  number: true,
  name: true,
  floorLabel: true,
  floorOrder: true,
  apartmentCategory: true,
  source: true,
  pmsStatus: true,
  active: true,
  version: true,
  areaType: { select: { id: true, label: true, labels: true } },
  responsible: { select: { id: true, displayName: true } },
  responsibleDepartment: { select: { id: true, name: true } },
  notes: { where: { archivedAt: null }, select: { body: true, pinned: true, createdAt: true }, orderBy: { createdAt: 'desc' as const } },
} as const;
type Row = NonNullable<Awaited<ReturnType<typeof loadRow>>>;
const loadRow = (tx: Tx, id: string) => tx.location.findUnique({ where: { id }, select: rowSelect });

function rowOf(row: Row): LocationRow {
  return {
    id: row.id,
    unitId: row.unitId,
    kind: row.kind,
    number: row.number,
    name: row.name,
    floorLabel: row.floorLabel,
    floorOrder: row.floorOrder,
    apartmentCategory: row.apartmentCategory,
    areaType: row.areaType ? { id: row.areaType.id, label: row.areaType.label, labelEn: english(row.areaType.labels) } : null,
    source: row.source,
    pmsStatus: row.pmsStatus,
    responsible: row.responsible ? { userId: row.responsible.id, name: row.responsible.displayName } : null,
    responsibleDepartment: row.responsibleDepartment,
    active: row.active,
    pinnedNote: row.notes.find((note) => note.pinned)?.body ?? null,
    notes: row.notes.length,
    version: row.version,
  };
}

/** LC-1: the right in a hotel (Central has no locations). */
const manageIn = (tx: Tx, ctx: AuthContext, unitId: string, access: 'read' | 'write') =>
  authorize(tx, ctx, MANAGE, { unitId, access, hotelOnly: true });

/** ADM-59: the apartments and areas of a hotel, apartments by floor and number, areas by name. */
export async function listLocations(
  ctx: AuthContext,
  query: { unitId: string; kind?: LocationKind | null; q?: string | null; showInactive?: boolean },
): Promise<LocationList> {
  if (!isUuid(query.unitId)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    await manageIn(tx, ctx, query.unitId, 'read');
    const q = query.q?.trim();
    const rows = await tx.location.findMany({
      where: {
        unitId: query.unitId,
        ...(query.kind ? { kind: query.kind } : {}),
        ...(query.showInactive ? {} : { active: true }),
        ...(q
          ? {
              OR: [
                { number: { contains: likeText(q), mode: 'insensitive' as const } },
                { name: { contains: likeText(q), mode: 'insensitive' as const } },
              ],
            }
          : {}),
      },
      orderBy: [{ kind: 'asc' }, { floorOrder: { sort: 'asc', nulls: 'last' } }, { number: 'asc' }, { name: 'asc' }, { id: 'asc' }],
      take: 1000,
      select: rowSelect,
    });
    return { unitId: query.unitId, items: rows.map(rowOf), may: { manage: !ctx.viewAs } };
  });
}

/** ADM-60: one location with its notes; who keeps the locations, or a technician of the hotel (LC-5). */
export async function getLocation(ctx: AuthContext, id: string): Promise<LocationDetail> {
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const row = await loadRow(tx, id);
    if (!row) throw notFound();
    const manage = await can(tx, ctx, MANAGE, { unitId: row.unitId, access: 'read' });
    const technician = await can(tx, ctx, TECHNICIAN, { unitId: row.unitId, access: 'read' });
    if (!manage && !technician) throw notFound();
    const notes = await tx.locationNote.findMany({
      where: { locationId: id, archivedAt: null },
      orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }],
      include: { createdBy: { select: { displayName: true } } },
    });
    return {
      ...rowOf(row),
      noteList: notes.map((note) => ({
        id: note.id,
        body: note.body,
        pinned: note.pinned,
        createdAt: note.createdAt.toISOString(),
        updatedAt: note.updatedAt.toISOString(),
        author: note.createdBy?.displayName ?? null,
        version: note.version,
      })),
      may: { manage: manage && !ctx.viewAs, notes: !ctx.viewAs },
    };
  });
}

export interface LocationInput {
  kind: LocationKind;
  number?: string | null;
  name?: string | null;
  floorLabel?: string | null;
  floorOrder?: number | null;
  apartmentCategory?: string | null;
  areaTypeId?: string | null;
  responsibleUserId?: string | null;
  responsibleDepartmentId?: string | null;
}

const clean = (text: string | null | undefined, max: number, field: string) => {
  const value = text?.trim() || null;
  if (value && value.length > max) throw invalid(field, 'too_long', `At most ${max} characters`);
  return value;
};

/** LC-2, LC-6: the values of a location, checked in its hotel. */
async function valuesOf(tx: Tx, unitId: string, input: LocationInput) {
  const number = clean(input.number, 20, 'number');
  const name = clean(input.name, 80, 'name');
  if (input.kind === 'APARTMENT' && !number) throw invalid('number', 'required', 'The apartment number');
  if (input.kind === 'AREA' && !name) throw invalid('name', 'required', 'The name of the area');
  if (input.kind === 'AREA' && !input.areaTypeId) throw invalid('areaTypeId', 'required', 'The type of the area');
  if (input.areaTypeId) await assertValueUsable(tx, AREA_TYPES, unitId, input.areaTypeId, 'areaTypeId');
  if (
    input.floorOrder !== undefined &&
    input.floorOrder !== null &&
    (!Number.isInteger(input.floorOrder) || Math.abs(input.floorOrder) > 200)
  ) {
    throw invalid('floorOrder', 'range', 'A floor number');
  }
  if (input.responsibleUserId) {
    const works = await tx.roleAssignment.count({
      where: {
        userId: input.responsibleUserId,
        endedAt: null,
        OR: [{ scopeUnitId: unitId }, { scopeType: { in: ['ALL_HOTELS', 'GROUP_WIDE'] } }],
        user: { status: { not: 'DEACTIVATED' } },
      },
    });
    if (works === 0) throw invalid('responsibleUserId', 'not_in_hotel', 'Someone who works in this hotel');
  }
  if (input.responsibleDepartmentId) {
    const on = await tx.unitDepartment.count({ where: { unitId, departmentId: input.responsibleDepartmentId, active: true } });
    if (on === 0) throw invalid('responsibleDepartmentId', 'not_in_hotel', 'A department of this hotel');
  }
  return {
    number: input.kind === 'APARTMENT' ? number : null,
    name: name ?? (number as string),
    floorLabel: clean(input.floorLabel, 20, 'floorLabel'),
    floorOrder: input.floorOrder ?? null,
    apartmentCategory: input.kind === 'APARTMENT' ? clean(input.apartmentCategory, 60, 'apartmentCategory') : null,
    areaTypeId: input.kind === 'AREA' ? (input.areaTypeId ?? null) : null,
    responsibleUserId: input.responsibleUserId ?? null,
    responsibleDepartmentId: input.responsibleDepartmentId ?? null,
  };
}

/** LC-2: a number or area name that exists answers in plain words, also when two arrive at once. */
function namesTaken(error: unknown): never {
  if (isUniqueViolation(error)) {
    const constraint = violatedConstraint(error);
    if (constraint.includes('locations_apartment_number_key')) throw taken('number');
    if (constraint.includes('locations_area_name_key')) throw taken('name');
  }
  if (raisedByDatabase(error, 'LOCATION_NOT_IN_HOTEL'))
    throw new AppError('NOT_AVAILABLE_FOR_UNIT_TYPE', 422, 'This is only available for hotels.');
  throw error;
}

/** ADM-59 "Add apartment", "Add area" (LC-1, LC-2, LC-6). The same id again answers the location. */
export async function createLocation(ctx: AuthContext, id: string, input: LocationInput & { unitId: string }): Promise<LocationRow> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id) || !isUuid(input.unitId)) throw notFound();
  if (input.kind !== 'APARTMENT' && input.kind !== 'AREA') throw invalid('kind', 'invalid', 'Apartment or area');
  return withScope(scopeOf(ctx), async (tx) => {
    await manageIn(tx, ctx, input.unitId, 'write');
    const existing = await loadRow(tx, id);
    if (existing) {
      if (existing.unitId !== input.unitId) throw notFound();
      return rowOf(existing);
    }
    const values = await valuesOf(tx, input.unitId, input);
    await tx.location.create({ data: { id, unitId: input.unitId, kind: input.kind, ...values, createdById: ctx.principal.userId } });
    await writeAudit(tx, actorOf(ctx, input.unitId), {
      unitId: input.unitId,
      module: 'admin',
      entityType: 'Location',
      entityId: id,
      action: 'CREATE',
      changes: [
        { field: 'kind', old: null, new: input.kind },
        { field: 'number', old: null, new: values.number },
        { field: 'name', old: null, new: values.name },
      ],
    });
    return rowOf((await loadRow(tx, id)) as Row);
  }).catch((error: unknown) =>
    sameIdAgain(error, () =>
      withScope(scopeOf(ctx), async (tx) => {
        const row = await loadRow(tx, id);
        return row && row.unitId === input.unitId ? rowOf(row) : null;
      }),
    ).catch(namesTaken),
  );
}

const PMS_FIELDS = ['number', 'floorLabel', 'floorOrder', 'apartmentCategory'] as const;

/** ADM-59 "Change" (LC-2, LC-4, LC-6), with the version counter. */
export async function updateLocation(
  ctx: AuthContext,
  id: string,
  input: Omit<LocationInput, 'kind'> & { version: number },
): Promise<LocationRow> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const first = await tx.location.findUnique({ where: { id }, select: { unitId: true } });
    if (!first) throw notFound();
    await manageIn(tx, ctx, first.unitId, 'write');
    await tx.$queryRaw`SELECT 1 AS locked FROM locations WHERE id = ${id}::uuid FOR UPDATE`;
    const before = await tx.location.findUniqueOrThrow({ where: { id } });
    if (before.version !== input.version) throw conflict();
    const merged: LocationInput = {
      kind: before.kind,
      number: input.number === undefined ? before.number : input.number,
      name: input.name === undefined ? before.name : input.name,
      floorLabel: input.floorLabel === undefined ? before.floorLabel : input.floorLabel,
      floorOrder: input.floorOrder === undefined ? before.floorOrder : input.floorOrder,
      apartmentCategory: input.apartmentCategory === undefined ? before.apartmentCategory : input.apartmentCategory,
      areaTypeId: input.areaTypeId === undefined ? before.areaTypeId : input.areaTypeId,
      responsibleUserId: input.responsibleUserId === undefined ? before.responsibleUserId : input.responsibleUserId,
      responsibleDepartmentId: input.responsibleDepartmentId === undefined ? before.responsibleDepartmentId : input.responsibleDepartmentId,
    };
    const values = await valuesOf(tx, before.unitId, merged);
    const changes = (Object.keys(values) as (keyof typeof values)[])
      .filter((key) => (before as Record<string, unknown>)[key] !== values[key])
      .map((key) => ({ field: key, old: (before as Record<string, unknown>)[key] ?? null, new: values[key] }));
    if (before.source === 'PMS' && changes.some((change) => (PMS_FIELDS as readonly string[]).includes(change.field))) {
      throw new AppError('LOCATION_FROM_PMS', 409, 'This comes from Clock PMS and changes there.');
    }
    if (changes.length > 0) {
      await tx.location.update({ where: { id }, data: { ...values, version: { increment: 1 } } });
      await writeAudit(tx, actorOf(ctx, before.unitId), {
        unitId: before.unitId,
        module: 'admin',
        entityType: 'Location',
        entityId: id,
        action: 'UPDATE',
        changes,
      });
    }
    return rowOf((await loadRow(tx, id)) as Row);
  }).catch(namesTaken);
}

/** LC-3: out of use, or back in use (LC-2 checked again by the database). */
export async function setLocationActive(ctx: AuthContext, id: string, input: { version: number; active: boolean }): Promise<LocationRow> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const first = await tx.location.findUnique({ where: { id }, select: { unitId: true } });
    if (!first) throw notFound();
    await manageIn(tx, ctx, first.unitId, 'write');
    await tx.$queryRaw`SELECT 1 AS locked FROM locations WHERE id = ${id}::uuid FOR UPDATE`;
    const before = await tx.location.findUniqueOrThrow({ where: { id }, select: { version: true, active: true, unitId: true } });
    if (before.version !== input.version) throw conflict();
    if (before.active === input.active)
      throw new AppError('INVALID_STATE', 409, input.active ? 'It is in use already.' : 'It is out of use already.');
    await tx.location.update({ where: { id }, data: { active: input.active, version: { increment: 1 } } });
    await writeAudit(tx, actorOf(ctx, before.unitId), {
      unitId: before.unitId,
      module: 'admin',
      entityType: 'Location',
      entityId: id,
      action: input.active ? 'RESTORE' : 'ARCHIVE',
      changes: [{ field: 'active', old: before.active, new: input.active }],
    });
    return rowOf((await loadRow(tx, id)) as Row);
  }).catch(namesTaken);
}

// ── Notes (LC-5) ─────────────────────────────────────────────────────────────

/** Who may write notes: who keeps the locations, or a technician of the hotel. */
async function notesIn(tx: Tx, ctx: AuthContext, unitId: string) {
  if (await can(tx, ctx, MANAGE, { unitId, access: 'write' })) return;
  if (await can(tx, ctx, TECHNICIAN, { unitId, access: 'write' })) return;
  // One answer whether the technology module runs in the hotel or not.
  throw new AppError('PERMISSION_DENIED', 403, 'Notes need the right to keep the locations or to work on tickets.');
}

/** A note on a location; the same id again answers the location. */
export async function addLocationNote(
  ctx: AuthContext,
  locationId: string,
  id: string,
  input: { body: string; pinned: boolean },
): Promise<LocationDetail> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(locationId) || !isUuid(id)) throw notFound();
  const body = input.body.trim();
  if (!body) throw invalid('body', 'required', 'The note');
  if (body.length > 2000) throw invalid('body', 'too_long', 'At most 2,000 characters');
  await withScope(scopeOf(ctx), async (tx) => {
    const location = await tx.location.findUnique({ where: { id: locationId }, select: { unitId: true } });
    if (!location) throw notFound();
    await notesIn(tx, ctx, location.unitId);
    const existing = await tx.locationNote.findUnique({ where: { id }, select: { locationId: true } });
    if (existing) {
      if (existing.locationId !== locationId) throw notFound();
      return;
    }
    await tx.locationNote.create({
      data: { id, unitId: location.unitId, locationId, body, pinned: input.pinned, createdById: ctx.principal.userId },
    });
    await writeAudit(tx, actorOf(ctx, location.unitId), {
      unitId: location.unitId,
      module: 'admin',
      entityType: 'LocationNote',
      entityId: id,
      root: { entityType: 'Location', entityId: locationId },
      action: 'CREATE',
      changes: [
        { field: 'body', old: null, new: body },
        { field: 'pinned', old: null, new: input.pinned },
      ],
    });
  }).catch((error: unknown) =>
    sameIdAgain(error, () => withScope(scopeOf(ctx), (tx) => tx.locationNote.findUnique({ where: { id }, select: { id: true } }))),
  );
  return getLocation(ctx, locationId);
}

/** A note changed (the earlier text stays in the history) or archived. */
export async function updateLocationNote(
  ctx: AuthContext,
  id: string,
  input: { version: number; body?: string; pinned?: boolean; archive?: true },
): Promise<LocationDetail> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id)) throw notFound();
  const locationId = await withScope(scopeOf(ctx), async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM location_notes WHERE id = ${id}::uuid FOR UPDATE`;
    const note = await tx.locationNote.findUnique({ where: { id } });
    if (!note || note.archivedAt) throw notFound();
    await notesIn(tx, ctx, note.unitId);
    if (note.version !== input.version) throw conflict();
    const body = input.body === undefined ? note.body : input.body.trim();
    if (!body) throw invalid('body', 'required', 'The note');
    if (body.length > 2000) throw invalid('body', 'too_long', 'At most 2,000 characters');
    const pinned = input.pinned ?? note.pinned;
    await tx.locationNote.update({
      where: { id },
      data: { body, pinned, ...(input.archive ? { archivedAt: ctx.now } : {}), version: { increment: 1 } },
    });
    await writeAudit(tx, actorOf(ctx, note.unitId), {
      unitId: note.unitId,
      module: 'admin',
      entityType: 'LocationNote',
      entityId: id,
      root: { entityType: 'Location', entityId: note.locationId },
      action: input.archive ? 'ARCHIVE' : 'UPDATE',
      changes: [
        ...(body !== note.body ? [{ field: 'body', old: note.body, new: body }] : []),
        ...(pinned !== note.pinned ? [{ field: 'pinned', old: note.pinned, new: pinned }] : []),
        ...(input.archive ? [{ field: 'archived', old: null, new: true }] : []),
      ],
    });
    return note.locationId;
  });
  return getLocation(ctx, locationId);
}

// ── The picker (LC-7, OPS-42) ────────────────────────────────────────────────

export interface LocationPick {
  id: string;
  kind: LocationKind;
  label: string;
  sub: string | null;
}

/** The active locations of a hotel, for everyone who works there; by name, in parts (PK-1). */
export async function pickLocations(ctx: AuthContext, unitId: string, query: PickQuery = {}): Promise<PickPage<LocationPick>> {
  if (!isUuid(unitId)) throw notFound();
  const limit = pickLimit(query.limit);
  const after = query.cursor ? decodeNameCursor(query.cursor) : null;
  return withScope(scopeOf(ctx), async (tx) => {
    // Anyone with a role in the hotel picks its places (a record they file names a place there).
    if (!ctx.grants.units.has(unitId)) throw notFound();
    const q = query.q?.trim();
    const rows = await tx.location.findMany({
      where: {
        unitId,
        active: true,
        ...(q
          ? {
              OR: [
                { number: { contains: likeText(q), mode: 'insensitive' as const } },
                { name: { contains: likeText(q), mode: 'insensitive' as const } },
              ],
            }
          : {}),
        ...(after ? { OR: [{ name: { gt: after.name } }, { name: after.name, id: { gt: after.id } }] } : {}),
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: limit + 1,
      select: { id: true, kind: true, name: true, number: true, floorLabel: true, areaType: { select: { label: true } } },
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => ({
        id: row.id,
        kind: row.kind,
        label: row.kind === 'APARTMENT' && row.number !== row.name ? `${row.number} · ${row.name}` : row.name,
        sub: row.kind === 'APARTMENT' ? row.floorLabel : (row.areaType?.label ?? null),
      })),
      nextCursor: rows.length > limit && last ? encodeNameCursor(last.name, last.id) : null,
    };
  });
}
