// Interfaces (slice 2h part 2; SA-12; PLAT-50, PLAT-06; rules IF-1 to IF-8, decisions D-1 to D-3, D-5).
// One row per interface of the list in code (`registry.ts`), for the group or a hotel. The portal checks
// each one regularly (`interfaces.check`): the result is its health, its last success and how it runs
// here. After `interfaces.failure.notifyAfterConsecutive` failed checks in a row system administration is
// told once, and again when it works again. No page waits for an interface: the check runs in the
// background, and whatever uses a service keeps its own fallback. The four built services are core:
// never switched off. Switching on, off or to manual is for interfaces that can be off; switching on needs
// a documented processor when personal data is sent (also a rule in the database).
import { raisedByDatabase } from '../../db/conflicts';
import { systemScope, withScope, type Tx } from '../../db/scope';
import { writeAudit } from '../audit/audit.service';
import { berlinTime } from '../dates';
import { scrub } from '../error-log/summary';
import { AppError } from '../errors';
import { isUuid } from '../lists';
import { notify } from '../notifications/notify';
import { authorize, holdsGroupRight, unitsWhere } from '../rights/engine/authorize';
import { actorOf, scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';
import { INTERFACE_SETTINGS } from '../settings/catalogue';
import { getSetting } from '../settings/settings.service';
import { interfaceDef, type CheckResult } from './registry';

const VIEW = 'admin.interfaces_view';
const MANAGE = 'admin.interfaces_manage';

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const conflict = () => new AppError('VERSION_CONFLICT', 409, 'Someone else changed this in the meantime. Please reload.');
const denied = () => new AppError('PERMISSION_DENIED', 403, 'Interfaces are changed and checked by who manages them for the whole group.');

/** IF-3: the state shown. */
export type InterfaceState = 'INACTIVE' | 'MANUAL' | 'ERROR' | 'UNKNOWN' | 'ACTIVE';

export interface InterfaceView {
  id: string;
  key: string;
  label: { de: string; en: string };
  purpose: { de: string; en: string };
  unit: { id: string; shortName: string } | null;
  state: InterfaceState;
  active: boolean;
  mode: 'AUTOMATIC' | 'MANUAL';
  core: boolean;
  sendsPersonalData: boolean;
  runsAs: string | null;
  lastCheckAt: string | null;
  lastSuccessAt: string | null;
  lastErrorAt: string | null;
  lastError: string | null;
  failuresInARow: number;
  /** Since when the outage is known (system administration was told); null while it works. */
  outageSince: string | null;
  /** The virus check only (SC-2): files that still wait for their check, and since when the oldest waits. */
  waitingFiles: { count: number; since: string } | null;
  /** The service in the processor register; only for who may see the register. */
  processor: { id: string; name: string; state: 'DOCUMENTED' | 'DOCUMENTATION_MISSING' | 'RETIRED' } | null;
  may: { check: boolean; change: boolean };
  version: number;
}

const include = { unit: { select: { id: true, shortName: true } } } as const;
type Row = Awaited<ReturnType<Tx['interfaceConnection']['findUniqueOrThrow']>> & { unit: { id: string; shortName: string } | null };

const stateOf = (row: { active: boolean; mode: string; health: string }): InterfaceState =>
  !row.active
    ? 'INACTIVE'
    : row.mode === 'MANUAL'
      ? 'MANUAL'
      : row.health === 'ERROR'
        ? 'ERROR'
        : row.health === 'UNKNOWN'
          ? 'UNKNOWN'
          : 'ACTIVE';

/**
 * Rule X-18. Seeing: a group service for whoever may see interfaces in a hotel; a hotel's own interface
 * where the reader holds that right. Changing and "Check now": the right held group-wide: the rows are
 * written at group level, so a holder for single hotels changes nothing (review 04, F-14, F-18).
 */
const seesIn = (ctx: AuthContext, unitId: string | null): boolean => {
  const held = unitsWhere(ctx, VIEW);
  return unitId === null ? held.all || held.unitIds.length > 0 : held.all || held.unitIds.includes(unitId);
};
const manages = (ctx: AuthContext): boolean => unitsWhere(ctx, MANAGE).all && !ctx.viewAs;

async function viewOf(tx: Tx, ctx: AuthContext, row: Row): Promise<InterfaceView> {
  const def = interfaceDef(row.interfaceKey);
  const manage = manages(ctx);
  // The register is shown to who keeps it, not to everyone with some group-wide grant.
  const processor =
    row.processorId && holdsGroupRight(ctx, 'admin.processors_manage')
      ? await tx.processor.findUnique({ where: { id: row.processorId }, select: { id: true, name: true, state: true } })
      : null;
  let waitingFiles: InterfaceView['waitingFiles'] = null;
  if (row.interfaceKey === 'virus-scan') {
    const waiting = await tx.fileBlob.aggregate({
      where: { scanStatus: 'PENDING', purgedAt: null },
      _count: { _all: true },
      _min: { createdAt: true },
    });
    if (waiting._count._all > 0 && waiting._min.createdAt)
      waitingFiles = { count: waiting._count._all, since: waiting._min.createdAt.toISOString() };
  }
  return {
    id: row.id,
    key: row.interfaceKey,
    label: def?.label ?? { de: row.interfaceKey, en: row.interfaceKey },
    purpose: def?.purpose ?? { de: '', en: '' },
    unit: row.unit,
    state: stateOf(row),
    active: row.active,
    mode: row.mode,
    core: row.core,
    sendsPersonalData: row.sendsPersonalData,
    runsAs: row.runsAs,
    lastCheckAt: row.lastCheckAt?.toISOString() ?? null,
    lastSuccessAt: row.lastSuccessAt?.toISOString() ?? null,
    lastErrorAt: row.lastErrorAt?.toISOString() ?? null,
    lastError: row.lastError,
    failuresInARow: row.consecutiveFailures,
    outageSince: row.outageNotifiedAt?.toISOString() ?? null,
    waitingFiles,
    processor,
    may: { check: manage, change: manage && !row.core },
    version: row.version,
  };
}

/** SA-12: the interfaces the reader may see: the group's, and their hotels' (IF-8, D-3). */
export async function listInterfaces(ctx: AuthContext, query: { unitId?: string; state?: string } = {}): Promise<InterfaceView[]> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, VIEW, { unitId: 'ANY', access: 'read' });
    const rows = await tx.interfaceConnection.findMany({
      where: query.unitId && isUuid(query.unitId) ? { OR: [{ unitId: query.unitId }, { unitId: null }] } : {},
      include,
    });
    const views: InterfaceView[] = [];
    for (const row of rows) if (seesIn(ctx, row.unitId)) views.push(await viewOf(tx, ctx, row));
    return views
      .filter((view) => !query.state || view.state === query.state)
      .sort((a, b) => a.label.de.localeCompare(b.label.de, 'de') || (a.unit?.shortName ?? '').localeCompare(b.unit?.shortName ?? '', 'de'));
  });
}

export async function interfaceDetail(ctx: AuthContext, id: string): Promise<InterfaceView> {
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, VIEW, { unitId: 'ANY', access: 'read' });
    const row = await tx.interfaceConnection.findUnique({ where: { id }, include });
    if (!row || !seesIn(ctx, row.unitId)) throw notFound();
    return viewOf(tx, ctx, row);
  });
}

/** Writes the result of a check and tells system administration about an outage and its end, once each (IF-4). */
async function applyCheck(tx: Tx, id: string, result: CheckResult, now: Date): Promise<void> {
  await tx.$queryRaw`SELECT 1 AS locked FROM interface_connections WHERE id = ${id}::uuid FOR UPDATE`;
  const row = await tx.interfaceConnection.findUnique({ where: { id } });
  if (!row) return;
  const def = interfaceDef(row.interfaceKey);
  const name = def?.label.de ?? row.interfaceKey;
  const tell = (event: 'interfaces.outage' | 'interfaces.restored') =>
    notify(tx, {
      event,
      recordType: 'InterfaceConnection',
      recordId: id,
      unitId: row.unitId,
      // D-3: system administration; for a hotel's own interface also who may see interfaces there.
      recipients: row.unitId ? { holders: { right: VIEW, unitId: row.unitId } } : { groupHolders: { right: 'admin.system_status_view' } },
      actorUserId: null,
      // The name in both languages (the message is written in the reader's); the time as the hotels' clocks show it.
      params: { key: row.interfaceKey, name, nameEn: def?.label.en ?? row.interfaceKey, time: berlinTime(now) },
      dedupeKey: `${event}:${id}:${now.toISOString()}`,
    });
  if (result.ok) {
    await tx.interfaceConnection.update({
      where: { id },
      data: { health: 'OK', runsAs: result.runsAs, lastCheckAt: now, lastSuccessAt: now, consecutiveFailures: 0, outageNotifiedAt: null },
    });
    if (row.outageNotifiedAt) await tell('interfaces.restored');
    return;
  }
  const failures = row.consecutiveFailures + 1;
  const notifyAfter = await getSetting(tx, INTERFACE_SETTINGS.notifyAfterConsecutive);
  const announce = failures >= notifyAfter && !row.outageNotifiedAt;
  await tx.interfaceConnection.update({
    where: { id },
    data: {
      health: 'ERROR',
      runsAs: result.runsAs,
      lastCheckAt: now,
      lastErrorAt: now,
      // The reason without anything that could name a person or a place on the server.
      lastError: scrub(result.message ?? 'failed'),
      consecutiveFailures: failures,
      ...(announce ? { outageNotifiedAt: now } : {}),
    },
  });
  if (announce) await tell('interfaces.outage');
}

/** For tests: a check per interface key, in place of the registry's. */
export type CheckOverrides = Record<string, () => Promise<CheckResult>>;

/**
 * IF-2: the job `interfaces.check` (every minute): checks the active, automatic interfaces whose last
 * check is older than `interfaces.check.intervalMinutes`. `force` checks them all now.
 */
export async function checkInterfaces(
  options: { now?: Date; force?: boolean; checks?: CheckOverrides } = {},
): Promise<{ checked: number; failed: number }> {
  const now = options.now ?? new Date();
  const due = await withScope(systemScope('interfaces: check'), async (tx) => {
    const minutes = await getSetting(tx, INTERFACE_SETTINGS.checkIntervalMinutes);
    return tx.interfaceConnection.findMany({
      where: {
        active: true,
        mode: 'AUTOMATIC',
        ...(options.force ? {} : { OR: [{ lastCheckAt: null }, { lastCheckAt: { lte: new Date(now.getTime() - minutes * 60_000) } }] }),
      },
      select: { id: true, interfaceKey: true },
    });
  });
  let failed = 0;
  let checked = 0;
  for (const row of due) {
    const check = options.checks?.[row.interfaceKey] ?? interfaceDef(row.interfaceKey)?.check;
    // An interface the code no longer knows is left as it is.
    if (!check) continue;
    // The check itself runs outside any transaction: it talks to the outside service (IF-5).
    const result = await check();
    await withScope(systemScope('interfaces: check'), (tx) => applyCheck(tx, row.id, result, now));
    checked += 1;
    if (!result.ok) failed += 1;
  }
  return { checked, failed };
}

/** IF-6: "Check now". */
export async function checkInterfaceNow(ctx: AuthContext, id: string, checks?: CheckOverrides): Promise<InterfaceView> {
  if (!isUuid(id)) throw notFound();
  const row = await withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, MANAGE, { unitId: 'ANY', access: 'write' });
    if (!manages(ctx)) throw denied();
    return tx.interfaceConnection.findUnique({ where: { id }, select: { id: true, interfaceKey: true, active: true, mode: true } });
  });
  if (!row) throw notFound();
  // IF-9: a check is for an interface that is switched on and runs by itself.
  if (!row.active || row.mode !== 'AUTOMATIC')
    throw new AppError('INVALID_STATE', 409, 'This interface is switched off or set to manual: there is nothing to check.');
  const check = checks?.[row.interfaceKey] ?? interfaceDef(row.interfaceKey)?.check;
  if (check) {
    const result = await check();
    await withScope(scopeOf(ctx), (tx) => applyCheck(tx, id, result, ctx.now));
  }
  return interfaceDetail(ctx, id);
}

/** IF-7: on, off, manual: only interfaces that are not core; switching on needs a documented processor (D-5). */
export async function changeInterface(
  ctx: AuthContext,
  id: string,
  input: { version: number; active?: boolean; mode?: 'AUTOMATIC' | 'MANUAL' },
): Promise<InterfaceView> {
  if (!isUuid(id)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, MANAGE, { unitId: 'ANY', access: 'write' });
    if (!manages(ctx)) throw denied();
    await tx.$queryRaw`SELECT 1 AS locked FROM interface_connections WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.interfaceConnection.findUnique({ where: { id } });
    if (!row) throw notFound();
    if (row.version !== input.version) throw conflict();
    if (row.core)
      throw new AppError('INTERFACE_CORE', 409, 'The portal cannot run without this service; it cannot be switched off or set to manual.');
    const active = input.active ?? row.active;
    if (active && row.sendsPersonalData) {
      const documented = row.processorId
        ? (await tx.processor.findUnique({ where: { id: row.processorId }, select: { state: true } }))?.state === 'DOCUMENTED'
        : false;
      if (!documented)
        throw new AppError(
          'PROCESSOR_NOT_DOCUMENTED',
          422,
          'This interface sends personal data: its service must be documented in the processor register first.',
        );
    }
    const changes = [
      ...(input.active !== undefined && input.active !== row.active ? [{ field: 'active', old: row.active, new: input.active }] : []),
      ...(input.mode !== undefined && input.mode !== row.mode ? [{ field: 'mode', old: row.mode, new: input.mode }] : []),
    ];
    if (changes.length > 0) {
      await tx.interfaceConnection.update({
        where: { id },
        data: {
          ...(input.active !== undefined ? { active: input.active } : {}),
          ...(input.mode !== undefined ? { mode: input.mode } : {}),
          // Switched on again or back to automatic: the next check says how it is.
          health: 'UNKNOWN',
          consecutiveFailures: 0,
          outageNotifiedAt: null,
          version: { increment: 1 },
        },
      });
      await writeAudit(tx, actorOf(ctx, row.unitId ?? undefined), {
        unitId: row.unitId,
        module: 'admin',
        entityType: 'InterfaceConnection',
        entityId: id,
        action: 'CONFIG_CHANGE',
        changes: [{ field: 'interface', old: row.interfaceKey, new: row.interfaceKey }, ...changes],
      });
    }
    return viewOf(tx, ctx, await tx.interfaceConnection.findUniqueOrThrow({ where: { id }, include }));
  }).catch((error: unknown) => {
    // The database's own rule (the trigger), should the service's check ever be passed by.
    if (raisedByDatabase(error, 'PROCESSOR_NOT_DOCUMENTED'))
      throw new AppError(
        'PROCESSOR_NOT_DOCUMENTED',
        422,
        'This interface sends personal data: its service must be documented in the processor register first.',
      );
    throw error;
  });
}

/**
 * The state of an interface for a module that depends on it (PLAT-06): `usable` only when it is switched
 * on, automatic and its last check did not fail. A module shows "automation unavailable – manual input
 * required" otherwise and offers its manual way.
 */
export async function interfaceState(
  tx: Tx,
  key: string,
  unitId: string | null = null,
): Promise<{ state: InterfaceState; usable: boolean }> {
  const row = await tx.interfaceConnection.findFirst({
    where: { interfaceKey: key, unitId },
    select: { active: true, mode: true, health: true },
  });
  if (!row) return { state: 'INACTIVE', usable: false };
  const state = stateOf(row);
  return { state, usable: state === 'ACTIVE' || state === 'UNKNOWN' };
}
