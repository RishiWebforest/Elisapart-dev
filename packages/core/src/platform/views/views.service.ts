// Saved views (slice 2f part 2; COM-19; PLAT-38, MGMT-22; rules SV-1 to SV-7, decisions D-6 to D-8).
// A view keeps how a person looks at a list: its filters, sort, columns (in order, shown or hidden) and
// rows per page, as the list's address would carry them. Personal views are their owner's; the Super
// Admin publishes a view as the default of a role (all hotels) or of a hotel. Which view a list opens
// with (SV-4): the person's start view, else their role's default, else their hotel's, else the list's
// own. A view never widens what the person sees (SV-5): it is only an address, read with their rights.
import { withScope, type Tx } from '../../db/scope';
import { isSameId, isUniqueViolation, violatedConstraint } from '../../db/conflicts';
import { writeAudit } from '../audit/audit.service';
import { AppError } from '../errors';
import { sameIdAgain } from '../same-id';
import { isUuid } from '../lists';
import { authorize, can, unitsWhere } from '../rights/engine/authorize';
import { actorOf, scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';
import { activeAssignment } from '../rights/visibility';
import { textIn } from '../languages/text';
import { VIEW_SETTINGS } from '../settings/catalogue';
import { getSetting } from '../settings/settings.service';

/** The lists with views (SV-1, D-6): the right that opens them, their filters and their columns. */
export const VIEW_LISTS = {
  tasks: { right: 'tasks.view', filters: ['tab', 'scope'], sorts: ['due', 'title', 'created', 'updated'], columns: [] },
  employees: {
    right: 'hr.employee_view',
    // As the page (decision D-4 of the demo): only who sees more than their own record.
    beyondOwn: true,
    filters: ['status', 'departmentId', 'workingTimeModelId', 'showDeactivated'],
    sorts: ['name', 'number', 'status'],
    columns: ['department', 'function', 'model', 'status', 'hotels'],
  },
  accounts: {
    right: 'admin.users_view',
    filters: ['filter', 'roleId'],
    sorts: ['name', 'status', 'lastSignIn'],
    columns: ['role', 'units', 'signin', 'status', 'lastSignIn'],
  },
} as const satisfies Record<
  string,
  { right: string; beyondOwn?: boolean; filters: readonly string[]; sorts: readonly string[]; columns: readonly string[] }
>;

/** SV-5: the person may open the list (its right, and beyond their own record where the list asks it). */
async function mayOpen(tx: Tx, ctx: AuthContext, list: (typeof VIEW_LISTS)[ViewListKey]): Promise<void> {
  await authorize(tx, ctx, list.right, { unitId: 'ANY', access: 'read' });
  if ('beyondOwn' in list && list.beyondOwn) {
    const beyond = ctx.grants.unitIds.some((unitId) => {
      const info = ctx.grants.units.get(unitId)?.get(list.right);
      return info !== undefined && info.missing.length === 0 && info.scopes.some((scope) => scope !== 'OWN');
    });
    if (!beyond) throw new AppError('PERMISSION_DENIED', 403, 'This list is not available to you.');
  }
}

export type ViewListKey = keyof typeof VIEW_LISTS;
export const VIEW_LIST_KEYS = Object.keys(VIEW_LISTS) as ViewListKey[];
const PAGE_SIZES = [10, 25, 50, 100];

export interface ViewSettings {
  /** The list's own filters, as its address carries them. */
  filters: Record<string, string>;
  /** A sort key of the list, `-` in front for descending; null: the list's own. */
  sort: string | null;
  /** Rows per page (U-2); null: the list's own. */
  limit: number | null;
  /** The columns in order, shown or hidden; null: the list's own. Lists of cards have none. */
  columns: { key: string; shown: boolean }[] | null;
}

export interface SavedViewView {
  id: string;
  listKey: ViewListKey;
  name: string;
  kind: 'PERSONAL' | 'ROLE_DEFAULT' | 'HOTEL_DEFAULT';
  /** For a default: the role or hotel it is published for. */
  target: string | null;
  basedOn: string | null;
  settings: ViewSettings;
  isStart: boolean;
  publishedBy: string | null;
  publishedAt: string | null;
  version: number;
  may: { change: boolean };
}

export interface ViewsOfList {
  listKey: ViewListKey;
  /** The person's own views and the defaults that apply to them. */
  views: SavedViewView[];
  /** The view the list opens with (SV-4); null: the list's own. */
  opening: string | null;
  /** The Super Admin: where a default can be published. */
  publish: { roles: { id: string; name: string }[]; units: { id: string; shortName: string }[] } | null;
}

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);
const conflict = () => new AppError('VERSION_CONFLICT', 409, 'Someone else changed this view in the meantime. Please reload.');
const duplicate = (field: string) =>
  new AppError('DUPLICATE', 409, 'This already exists.', [{ field, code: 'duplicate', message: 'Already used' }]);

function listOf(key: string): (typeof VIEW_LISTS)[ViewListKey] {
  if (!Object.hasOwn(VIEW_LISTS, key)) throw invalid('listKey', 'unknown', 'Unknown list.');
  return VIEW_LISTS[key as ViewListKey];
}

/** SV-1, SV-5: settings the list knows; anything else is refused. */
export function checkSettings(listKey: string, raw: unknown): ViewSettings {
  const list = listOf(listKey);
  const input = (raw ?? {}) as Partial<ViewSettings>;
  const filters: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.filters ?? {})) {
    if (!(list.filters as readonly string[]).includes(key))
      throw invalid(`settings.filters.${key}`, 'unknown', 'Not a filter of this list.');
    if (typeof value !== 'string' || value.length > 100) throw invalid(`settings.filters.${key}`, 'invalid', 'Not a value.');
    if (value) filters[key] = value;
  }
  const sort = input.sort ?? null;
  if (sort !== null && !(list.sorts as readonly string[]).includes(sort.replace(/^-/, '')))
    throw invalid('settings.sort', 'unknown', 'Not a sort of this list.');
  const limit = input.limit ?? null;
  if (limit !== null && !PAGE_SIZES.includes(limit)) throw invalid('settings.limit', 'invalid', 'Rows per page 10, 25, 50 or 100.');
  let columns: ViewSettings['columns'] = null;
  if (input.columns !== undefined && input.columns !== null) {
    const keys = input.columns.map((column) => column.key);
    const known = list.columns as readonly string[];
    if (keys.length !== known.length || new Set(keys).size !== keys.length || keys.some((key) => !known.includes(key)))
      throw invalid('settings.columns', 'invalid', 'Every column of the list, once.');
    columns = input.columns.map((column) => ({ key: column.key, shown: column.shown !== false }));
  }
  return { filters, sort, limit, columns };
}

/** The person's running roles (for their role's default). */
async function rolesOf(tx: Tx, ctx: AuthContext): Promise<string[]> {
  const rows = await tx.roleAssignment.findMany({
    where: { userId: ctx.principal.userId, ...activeAssignment(ctx.now) },
    select: { roleId: true },
  });
  return [...new Set(rows.map((row) => row.roleId))];
}

const include = {
  role: { select: { name: true } },
  unit: { select: { shortName: true } },
  basedOn: { select: { name: true } },
  publishedBy: { select: { displayName: true } },
} as const;
type Loaded = NonNullable<Awaited<ReturnType<typeof load>>>;
const load = (tx: Tx, id: string) => tx.savedView.findUnique({ where: { id }, include });

function viewOf(ctx: AuthContext, row: Loaded, publisher: boolean): SavedViewView {
  const roleName = row.role?.name as { de?: string; en?: string } | null | undefined;
  return {
    id: row.id,
    listKey: row.listKey as ViewListKey,
    name: row.name,
    kind: row.kind,
    target:
      row.kind === 'ROLE_DEFAULT'
        ? ((roleName?.de !== undefined ? textIn({ ...roleName, de: roleName.de }, ctx.principal.locale) : null) ?? null)
        : (row.unit?.shortName ?? null),
    basedOn: row.basedOn?.name ?? null,
    settings: row.settings as unknown as ViewSettings,
    isStart: row.isStart,
    publishedBy: row.publishedBy?.displayName ?? null,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    version: row.version,
    may: { change: row.kind === 'PERSONAL' ? row.ownerUserId === ctx.principal.userId && !ctx.viewAs : publisher && !ctx.viewAs },
  };
}

const mayPublish = (tx: Tx, ctx: AuthContext) => can(tx, ctx, 'platform.views_publish_default', { unitId: null, access: 'write' });

/** GET /saved-views (SV-4): the person's views of a list, the defaults that apply, which one opens. */
export async function listViews(ctx: AuthContext, listKey: string, activeUnitId: string | null = null): Promise<ViewsOfList> {
  const list = listOf(listKey);
  return withScope(scopeOf(ctx), async (tx) => {
    await mayOpen(tx, ctx, list);
    const roles = await rolesOf(tx, ctx);
    // X-18: a hotel's default view is for who holds the list's right in that hotel. Naming another hotel,
    // or holding some other role there, gives nothing (review 04, F-14).
    // For a list that shows more than the person's own record (Employees), the right has to reach beyond it.
    const held = unitsWhere(ctx, list.right);
    const beyondOwn = 'beyondOwn' in list && list.beyondOwn;
    const reaches = (unitId: string) =>
      !beyondOwn ||
      (ctx.grants.units
        .get(unitId)
        ?.get(list.right)
        ?.scopes.some((scope) => scope !== 'OWN') ??
        false);
    const units = (activeUnitId ? [activeUnitId] : ctx.grants.unitIds).filter(
      (id) => (held.all || held.unitIds.includes(id)) && reaches(id),
    );
    const rows = await tx.savedView.findMany({
      where: {
        listKey,
        OR: [
          { kind: 'PERSONAL', ownerUserId: ctx.principal.userId },
          { kind: 'ROLE_DEFAULT', roleId: { in: roles } },
          { kind: 'HOTEL_DEFAULT', unitId: { in: units } },
        ],
      },
      include,
      orderBy: [{ kind: 'asc' }, { name: 'asc' }, { id: 'asc' }],
    });
    const publisher = await mayPublish(tx, ctx);
    const start = rows.find((row) => row.kind === 'PERSONAL' && row.isStart);
    const roleDefault = rows
      .filter((row) => row.kind === 'ROLE_DEFAULT')
      .sort((a, b) => (a.publishedAt?.getTime() ?? 0) - (b.publishedAt?.getTime() ?? 0))[0];
    const hotelDefault = rows.find((row) => row.kind === 'HOTEL_DEFAULT' && (!activeUnitId || row.unitId === activeUnitId));
    const publish = publisher
      ? {
          roles: (await tx.role.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { key: 'asc' } })).map(
            (role) => {
              const name = role.name as { de?: string; en?: string };
              return { id: role.id, name: textIn({ ...name, de: name.de ?? '' }, ctx.principal.locale) };
            },
          ),
          units: await tx.unit.findMany({
            where: { archivedAt: null },
            select: { id: true, shortName: true },
            orderBy: { sortOrder: 'asc' },
          }),
        }
      : null;
    return {
      listKey: listKey as ViewListKey,
      views: rows.map((row) => viewOf(ctx, row, publisher)),
      opening: (start ?? roleDefault ?? hotelDefault)?.id ?? null,
      publish,
    };
  });
}

/** The view a list opens with, or a named one the person may use (pages read it before the list). */
export async function viewForList(
  ctx: AuthContext,
  listKey: string,
  viewId: string | null,
  activeUnitId: string | null,
): Promise<SavedViewView | null> {
  const { views, opening } = await listViews(ctx, listKey, activeUnitId);
  const wanted = viewId && isUuid(viewId) ? viewId : opening;
  return views.find((view) => view.id === wanted) ?? null;
}

export interface SaveViewInput {
  listKey: string;
  name: string;
  kind?: 'PERSONAL' | 'ROLE_DEFAULT' | 'HOTEL_DEFAULT';
  roleId?: string | null;
  unitId?: string | null;
  basedOnId?: string | null;
  settings: unknown;
  isStart?: boolean;
  /** SV-3: a default that replaces the one published for the same role or hotel (asked first). */
  replace?: boolean;
}

/**
 * Which unique rule of the table refused the row: a name the person already uses, a default that exists
 * for this role or hotel, or a second start view made at the same moment (the person's other window won).
 */
function uniqueRuleOf(error: unknown): unknown {
  if (!isUniqueViolation(error)) return error;
  const rule = violatedConstraint(error);
  if (rule.includes('saved_views_start_key'))
    return new AppError('VERSION_CONFLICT', 409, 'Someone else changed this in the meantime. Please reload.');
  if (rule.includes('saved_views_role_default_key')) return duplicate('roleId');
  if (rule.includes('saved_views_hotel_default_key')) return duplicate('unitId');
  return duplicate('name');
}

/** PUT /saved-views/:id (SV-2, SV-3). The same id sent twice returns the view. */
export async function saveView(ctx: AuthContext, id: string, input: SaveViewInput): Promise<SavedViewView> {
  const list = listOf(input.listKey);
  const settings = checkSettings(input.listKey, input.settings);
  const name = input.name.trim();
  if (!name || name.length > 60) throw invalid('name', 'required', 'A name of up to 60 characters.');
  const kind = input.kind ?? 'PERSONAL';
  if (ctx.viewAs) throw new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing is changed while viewing as someone else.');
  return withScope(scopeOf(ctx), async (tx) => {
    await mayOpen(tx, ctx, list);
    const existing = await load(tx, id);
    if (existing) {
      if (existing.listKey !== input.listKey) throw notFound();
      return viewOf(ctx, existing, await mayPublish(tx, ctx));
    }
    const me = ctx.principal.userId;
    if (kind === 'PERSONAL') {
      // V-12 (review 04, F-24): a person keeps at most so many views of their own, over all lists. Counted
      // under a lock per person, so two saves at the same moment cannot both take the last place.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`saved-views:${me}`}))`;
      const limit = await getSetting(tx, VIEW_SETTINGS.maxPerPerson, { at: ctx.now });
      // Review 05, F-38: views of lists the person can no longer open do not count (they cannot be reached to
      // delete them, and they show nowhere).
      const open: string[] = [];
      for (const key of VIEW_LIST_KEYS) {
        try {
          await mayOpen(tx, ctx, VIEW_LISTS[key]);
          open.push(key);
        } catch (error) {
          if (!(error instanceof AppError)) throw error;
        }
      }
      const mine = await tx.savedView.count({ where: { ownerUserId: me, kind: 'PERSONAL', listKey: { in: open } } });
      if (mine >= limit) {
        throw new AppError('VIEW_LIMIT', 409, `At most ${limit} views of your own. Delete one first.`, [
          { field: 'name', code: String(limit), message: `At most ${limit}` },
        ]);
      }
    }
    if (kind !== 'PERSONAL') {
      await authorize(tx, ctx, 'platform.views_publish_default', { unitId: null, access: 'write' });
      if (
        kind === 'ROLE_DEFAULT' &&
        !(input.roleId && isUuid(input.roleId) && (await tx.role.findUnique({ where: { id: input.roleId }, select: { id: true } })))
      )
        throw invalid('roleId', 'required', 'A role.');
      if (
        kind === 'HOTEL_DEFAULT' &&
        !(input.unitId && isUuid(input.unitId) && (await tx.unit.findUnique({ where: { id: input.unitId }, select: { id: true } })))
      )
        throw invalid('unitId', 'required', 'A hotel.');
      const target = kind === 'ROLE_DEFAULT' ? { roleId: input.roleId as string } : { unitId: input.unitId as string };
      const before = await tx.savedView.findFirst({ where: { listKey: input.listKey, kind, ...target }, select: { id: true } });
      if (before) {
        if (!input.replace) throw duplicate(kind === 'ROLE_DEFAULT' ? 'roleId' : 'unitId');
        await tx.savedView.delete({ where: { id: before.id } });
        await writeAudit(tx, actorOf(ctx, null), {
          unitId: null,
          module: 'platform',
          entityType: 'SavedView',
          entityId: before.id,
          action: 'DELETE',
          changes: [{ field: 'replacedBy', old: null, new: id }],
        });
      }
    }
    const basedOn =
      input.basedOnId && isUuid(input.basedOnId)
        ? await tx.savedView.findUnique({ where: { id: input.basedOnId }, select: { id: true } })
        : null;
    if (kind === 'PERSONAL' && input.isStart)
      await tx.savedView.updateMany({ where: { ownerUserId: me, listKey: input.listKey, isStart: true }, data: { isStart: false } });
    await tx.savedView.create({
      data: {
        id,
        listKey: input.listKey,
        name,
        kind,
        ownerUserId: kind === 'PERSONAL' ? me : null,
        roleId: kind === 'ROLE_DEFAULT' ? (input.roleId ?? null) : null,
        unitId: kind === 'HOTEL_DEFAULT' ? (input.unitId ?? null) : null,
        basedOnId: basedOn?.id ?? null,
        settings: settings as object,
        isStart: kind === 'PERSONAL' && input.isStart === true,
        publishedById: kind === 'PERSONAL' ? null : me,
        publishedAt: kind === 'PERSONAL' ? null : ctx.now,
        createdById: me,
        updatedById: me,
      },
    });
    await writeAudit(tx, actorOf(ctx, null), {
      unitId: null,
      module: 'platform',
      entityType: 'SavedView',
      entityId: id,
      action: 'CREATE',
      changes: [
        { field: 'name', old: null, new: name },
        { field: 'kind', old: null, new: kind },
      ],
    });
    return viewOf(ctx, (await load(tx, id)) as Loaded, await mayPublish(tx, ctx));
  }).catch((error: unknown) => {
    // X-19: the same view sent twice at once, or the id of a view that is not this person's.
    if (isSameId(error))
      return sameIdAgain(error, () =>
        withScope(scopeOf(ctx), async (tx) => {
          const row = await load(tx, id);
          if (!row || row.listKey !== input.listKey || (row.kind === 'PERSONAL' && row.ownerUserId !== ctx.principal.userId)) return null;
          return viewOf(ctx, row, await mayPublish(tx, ctx));
        }),
      );
    throw uniqueRuleOf(error);
  });
}

export interface ChangeViewInput {
  version: number;
  name?: string;
  settings?: unknown;
  isStart?: boolean;
}

async function forChange(tx: Tx, ctx: AuthContext, id: string, version: number): Promise<Loaded> {
  if (ctx.viewAs) throw new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing is changed while viewing as someone else.');
  if (!isUuid(id)) throw notFound();
  await tx.$queryRaw`SELECT id FROM saved_views WHERE id = ${id}::uuid FOR UPDATE`;
  const row = await load(tx, id);
  if (!row) throw notFound();
  if (row.kind === 'PERSONAL' ? row.ownerUserId !== ctx.principal.userId : !(await mayPublish(tx, ctx))) {
    throw row.kind === 'PERSONAL' ? notFound() : new AppError('PERMISSION_DENIED', 403, 'You may not change this view.');
  }
  if (row.version !== version) throw conflict();
  return row;
}

/** PATCH /saved-views/:id: rename, new settings, start view (SV-2, SV-7). */
export async function changeView(ctx: AuthContext, id: string, input: ChangeViewInput): Promise<SavedViewView> {
  return withScope(scopeOf(ctx), async (tx) => {
    const row = await forChange(tx, ctx, id, input.version);
    const name = input.name !== undefined ? input.name.trim() : row.name;
    if (!name || name.length > 60) throw invalid('name', 'required', 'A name of up to 60 characters.');
    const settings = input.settings !== undefined ? checkSettings(row.listKey, input.settings) : (row.settings as unknown as ViewSettings);
    if (input.isStart !== undefined && row.kind !== 'PERSONAL')
      throw invalid('isStart', 'personal_only', 'Only your own view can be your start view.');
    if (input.isStart)
      await tx.savedView.updateMany({
        where: { ownerUserId: ctx.principal.userId, listKey: row.listKey, isStart: true, id: { not: id } },
        data: { isStart: false },
      });
    await tx.savedView.update({
      where: { id },
      data: {
        name,
        settings: settings as object,
        ...(input.isStart !== undefined ? { isStart: input.isStart } : {}),
        ...(row.kind !== 'PERSONAL' ? { publishedById: ctx.principal.userId, publishedAt: ctx.now } : {}),
        version: { increment: 1 },
        updatedById: ctx.principal.userId,
        updatedAt: ctx.now,
      },
    });
    await writeAudit(tx, actorOf(ctx, null), {
      unitId: null,
      module: 'platform',
      entityType: 'SavedView',
      entityId: id,
      action: 'UPDATE',
      changes: [
        ...(name !== row.name ? [{ field: 'name', old: row.name, new: name }] : []),
        ...(input.settings !== undefined ? [{ field: 'settings', old: null, new: 'changed' }] : []),
        ...(input.isStart !== undefined && input.isStart !== row.isStart
          ? [{ field: 'isStart', old: row.isStart, new: input.isStart }]
          : []),
      ],
    });
    return viewOf(ctx, (await load(tx, id)) as Loaded, await mayPublish(tx, ctx));
  }).catch((error: unknown) => {
    throw uniqueRuleOf(error);
  });
}

/** DELETE /saved-views/:id: a personal view by its owner, a default by the Super Admin. Copies made from it keep their settings (the database clears their link). */
export async function deleteView(ctx: AuthContext, id: string, version: number): Promise<void> {
  await withScope(scopeOf(ctx), async (tx) => {
    const row = await forChange(tx, ctx, id, version);
    await tx.savedView.delete({ where: { id } });
    await writeAudit(tx, actorOf(ctx, null), {
      unitId: null,
      module: 'platform',
      entityType: 'SavedView',
      entityId: id,
      action: 'DELETE',
      changes: [{ field: 'name', old: row.name, new: null }],
    });
  });
}
