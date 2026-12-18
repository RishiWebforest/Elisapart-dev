// Units (hotels and Central): master data, branding, module stages, go-lives and parallel runs
// (SA-01, SA-03, SA-17). Rules: docs/plans/foundation.md M-1…M-14 and foundation-1b.md M-15…M-21.
import { isSameId, isUniqueViolation, raisedByDatabase, violatedConstraint } from '../../db/conflicts';
import { inOrder, systemScope, withScope, type Tx } from '../../db/scope';
import { SYSTEM_ACTOR } from '../../platform/actor';
import { writeAudit } from '../../platform/audit/audit.service';
import { berlinDate, dateOnly, dayOf } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { newId } from '../../platform/ids';
import { releaseVersion } from '../../platform/release';
import { authorize, can } from '../../platform/rights/engine/authorize';
import { actorOf, buildAuthContext, scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import type { ModuleKey } from '../../platform/rights/catalogue/types';
import { ABSENCE_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import { closeSessionsOfSwitchedOff } from '../time/tick';
import { MODULE_ROWS, moduleRow, type ModuleRow } from './module-rows';

type Stage = 'OFF' | 'TEST' | 'PILOT' | 'PRODUCTION';
const AUDIT_MODULE = 'admin';

export async function listUnitsInScope(tx: Tx) {
  return tx.unit.findMany({ orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }] });
}

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');

/**
 * C-1, C-2 (review 01, F-13): changes to one unit happen one after the other. Every changing function
 * takes this lock before it reads what it is about to check (version, stage, approvals), so the
 * second of two simultaneous changes sees the first one's result. Held until the transaction ends.
 * NO KEY: rows that only refer to the unit can still be written meanwhile.
 */
async function lockUnit(tx: Tx, unitId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 AS locked FROM units WHERE id = ${unitId}::uuid FOR NO KEY UPDATE`;
}

const overlap = () => new AppError('PERIOD_OVERLAP', 409, 'A parallel run for this module already covers these days.');
const invalidState = (message: string) => new AppError('INVALID_STATE', 409, message);
const validation = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, message, [{ field, code, message }]);

// ── Reading ──────────────────────────────────────────────────────────────────

interface ModuleState {
  id: string;
  module: ModuleKey;
  stage: Stage;
  stageSince: Date;
  currentGoLive: { id: string; effectiveDate: Date; approvedAt: Date; releaseVersion: string; approvedBy: { displayName: string } } | null;
}

export interface ModuleRowView {
  key: string;
  modules: ModuleKey[];
  neverOff: boolean;
  stage: Stage;
  /** Since when: the go-live date in production, else when the stage was set; null if never set. */
  since: string | null;
  /** An approval whose date hasn't come yet (stage still Test or Pilot). */
  pendingGoLive: { effectiveDate: string; approvedBy: string; approvedAt: string; releaseVersion: string } | null;
  /** The active parallel run of the row's modules. */
  parallelRun: { runIds: string[]; legacySystem: string; startsOn: string; plannedEndOn: string } | null;
}

function rowView(row: ModuleRow, states: Map<ModuleKey, ModuleState>, runs: ParallelRunRow[]): ModuleRowView {
  const [lead] = row.modules;
  const first = lead ? states.get(lead) : undefined;
  const stage: Stage = first?.stage ?? (row.neverOff ? 'PRODUCTION' : 'OFF');
  const goLive = first?.currentGoLive ?? null;
  const pending = goLive && stage !== 'PRODUCTION' ? goLive : null;
  const active = runs.filter((r) => row.modules.includes(r.module) && r.endedOn === null);
  const since =
    stage === 'PRODUCTION' && goLive ? dayOf(goLive.effectiveDate) : first && stage !== 'TEST' ? first.stageSince.toISOString() : null;
  return {
    key: row.key,
    modules: [...row.modules],
    neverOff: row.neverOff,
    stage,
    since,
    pendingGoLive: pending
      ? {
          effectiveDate: dayOf(pending.effectiveDate),
          approvedBy: pending.approvedBy.displayName,
          approvedAt: pending.approvedAt.toISOString(),
          releaseVersion: pending.releaseVersion,
        }
      : null,
    parallelRun: active[0]
      ? {
          runIds: active.map((r) => r.id),
          legacySystem: active[0].legacySystem,
          startsOn: dayOf(active[0].startsOn),
          plannedEndOn: dayOf(active[0].plannedEndOn),
        }
      : null,
  };
}

interface ParallelRunRow {
  id: string;
  unitId: string;
  module: ModuleKey;
  legacySystem: string;
  startsOn: Date;
  plannedEndOn: Date;
  endedOn: Date | null;
}

async function moduleStates(tx: Tx, unitIds: string[]) {
  const [states, runs] = await inOrder([
    () =>
      tx.unitModule.findMany({
        where: { unitId: { in: unitIds } },
        select: {
          id: true,
          unitId: true,
          module: true,
          stage: true,
          stageSince: true,
          currentGoLive: {
            select: {
              id: true,
              effectiveDate: true,
              approvedAt: true,
              releaseVersion: true,
              approvedBy: { select: { displayName: true } },
            },
          },
        },
      }),
    () =>
      tx.moduleParallelRun.findMany({
        where: { unitId: { in: unitIds } },
        select: { id: true, unitId: true, module: true, legacySystem: true, startsOn: true, plannedEndOn: true, endedOn: true },
        orderBy: { startsOn: 'desc' },
      }),
  ]);
  const byUnit = new Map<string, Map<ModuleKey, ModuleState>>();
  for (const s of states) {
    const map = byUnit.get(s.unitId) ?? new Map<ModuleKey, ModuleState>();
    map.set(s.module, s);
    byUnit.set(s.unitId, map);
  }
  const rows = (unitId: string) =>
    MODULE_ROWS.map((row) =>
      rowView(
        row,
        byUnit.get(unitId) ?? new Map(),
        runs.filter((r) => r.unitId === unitId),
      ),
    );
  return { rows, runs };
}

/** What SA-01 shows as a unit's status: Archived, else the furthest stage any of its modules reached. */
export type UnitDisplayStatus = 'ARCHIVED' | 'PRODUCTION' | 'PILOT' | 'TEST' | 'SETUP';

function displayStatus(status: string, rows: ModuleRowView[]): UnitDisplayStatus {
  if (status === 'ARCHIVED') return 'ARCHIVED';
  for (const stage of ['PRODUCTION', 'PILOT', 'TEST'] as const) if (rows.some((r) => r.stage === stage)) return stage;
  return 'SETUP';
}

export interface UnitSummary {
  id: string;
  type: 'HOTEL' | 'CENTRAL';
  code: string;
  name: string;
  shortName: string;
  status: UnitDisplayStatus;
  /** Number of module rows in each stage. */
  rowsByStage: Record<Stage, number>;
}

async function unitsWith(tx: Tx, ctx: AuthContext, key: string): Promise<string[]> {
  const ids: string[] = [];
  for (const unitId of ctx.grants.unitIds) if (await can(tx, ctx, key, { unitId, access: 'read' })) ids.push(unitId);
  return ids;
}

/** SA-01: the units whose settings the person may see. */
export async function listUnits(ctx: AuthContext): Promise<{ units: UnitSummary[]; mayCreate: boolean }> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, 'admin.settings_view', { unitId: 'ANY', access: 'read' });
    const ids = await unitsWith(tx, ctx, 'admin.settings_view');
    const units = await tx.unit.findMany({
      where: { id: { in: ids } },
      orderBy: [{ type: 'asc' }, { sortOrder: 'asc' }, { code: 'asc' }],
    });
    const { rows } = await moduleStates(tx, ids);
    return {
      units: units.map((unit) => {
        const unitRows = rows(unit.id);
        const rowsByStage: Record<Stage, number> = { OFF: 0, TEST: 0, PILOT: 0, PRODUCTION: 0 };
        for (const r of unitRows) rowsByStage[r.stage] += 1;
        return {
          id: unit.id,
          type: unit.type,
          code: unit.code,
          name: unit.name,
          shortName: unit.shortName,
          status: displayStatus(unit.status, unitRows),
          rowsByStage,
        };
      }),
      mayCreate: await can(tx, ctx, 'admin.units_manage', { unitId: null, access: 'write' }),
    };
  });
}

export interface GoLiveLogEntry {
  unitId: string;
  /** Module rows covered by this approval (or pilot start). */
  rows: string[];
  /** CANCELLED: an approval taken back before its date. WITHDRAWN: production taken back to pilot or off. */
  kind: 'GO_LIVE' | 'PILOT' | 'CANCELLED' | 'WITHDRAWN';
  effectiveDate: string;
  by: string;
  at: string;
  releaseVersion: string | null;
  parallelRunUntil: string | null;
}

const rowOfModule = (module: string) => MODULE_ROWS.find((r) => r.modules.includes(module as ModuleKey));

async function goLiveLog(tx: Tx, unitIds: string[]): Promise<GoLiveLogEntry[]> {
  const [records, pilots, returns] = await inOrder([
    () =>
      tx.goLiveRecord.findMany({
        where: { unitId: { in: unitIds } },
        select: {
          id: true,
          unitId: true,
          module: true,
          effectiveDate: true,
          approvedAt: true,
          releaseVersion: true,
          approvedBy: { select: { displayName: true } },
          parallelRun: { select: { plannedEndOn: true } },
        },
        orderBy: { approvedAt: 'desc' },
        take: 500,
      }),
    () =>
      tx.auditEntry.findMany({
        where: { unitId: { in: unitIds }, module: AUDIT_MODULE, entityType: 'UnitModule', action: 'STATUS_CHANGE' },
        select: { unitId: true, occurredAt: true, actorLabel: true, changes: true },
        orderBy: { occurredAt: 'desc' },
        take: 500,
      }),
    () =>
      // Approvals taken back before their date (cancelApprovals): the entry names the records.
      tx.auditEntry.findMany({
        where: { unitId: { in: unitIds }, module: AUDIT_MODULE, entityType: 'GoLiveRecord', action: 'RETURN' },
        select: { changes: true },
        take: 500,
      }),
  ]);
  const cancelled = new Set(
    returns.flatMap((entry) => {
      const ids = ((entry.changes ?? []) as { field: string; old?: unknown }[]).find((c) => c.field === 'records')?.old;
      return Array.isArray(ids) ? ids.map(String) : [];
    }),
  );
  const entries = new Map<string, GoLiveLogEntry>();
  for (const r of records) {
    const takenBack = cancelled.has(r.id);
    const key = `${takenBack ? 'C' : 'G'}:${r.unitId}:${r.approvedAt.toISOString()}:${r.approvedBy.displayName}`;
    const row = rowOfModule(r.module)?.key ?? r.module;
    const entry = entries.get(key) ?? {
      unitId: r.unitId,
      rows: [],
      kind: takenBack ? ('CANCELLED' as const) : ('GO_LIVE' as const),
      effectiveDate: dayOf(r.effectiveDate),
      by: r.approvedBy.displayName,
      at: r.approvedAt.toISOString(),
      releaseVersion: r.releaseVersion,
      parallelRunUntil: r.parallelRun && !takenBack ? dayOf(r.parallelRun.plannedEndOn) : null,
    };
    if (!entry.rows.includes(row)) entry.rows.push(row);
    entries.set(key, entry);
  }
  for (const p of pilots) {
    const changes = (p.changes ?? []) as { field: string; old?: unknown; new: unknown }[];
    const stage = changes.find((c) => c.field === 'stage');
    // Production taken back (to pilot or off) is a withdrawal, not a pilot start (review 01, F-12).
    const withdrawn = stage?.old === 'PRODUCTION';
    if (!withdrawn && stage?.new !== 'PILOT') continue;
    const row = String(changes.find((c) => c.field === 'row')?.new ?? '');
    const at = p.occurredAt.toISOString();
    const key = `${withdrawn ? 'W' : 'P'}:${p.unitId}:${at.slice(0, 16)}:${p.actorLabel}`;
    const entry = entries.get(key) ?? {
      unitId: p.unitId ?? '',
      rows: [],
      kind: withdrawn ? ('WITHDRAWN' as const) : ('PILOT' as const),
      effectiveDate: berlinDate(p.occurredAt),
      by: p.actorLabel,
      at,
      releaseVersion: null,
      parallelRunUntil: null,
    };
    if (row && !entry.rows.includes(row)) entry.rows.push(row);
    entries.set(key, entry);
  }
  // Rows in the order of the module list.
  const order = (key: string) => MODULE_ROWS.findIndex((r) => r.key === key);
  return [...entries.values()]
    .map((e) => ({ ...e, rows: e.rows.sort((a, b) => order(a) - order(b)) }))
    .sort((a, b) => b.at.localeCompare(a.at));
}

export interface UnitDetail {
  id: string;
  type: 'HOTEL' | 'CENTRAL';
  code: string;
  codeFixed: boolean;
  name: string;
  shortName: string;
  status: UnitDisplayStatus;
  version: number;
  branding: {
    displayName: string;
    /** null = the group colours. */
    colours: { primary: string; accent: string } | null;
    hasLogo: boolean;
    version: number | null;
  };
  rows: ModuleRowView[];
  goLiveLog: GoLiveLogEntry[];
  settings: { absenceColleagueDisplay: 'SICK' | 'ABSENT' };
  releaseVersion: string;
  may: { edit: boolean; manageModules: boolean; approveGoLive: boolean; setUnitSettings: boolean };
}

/** SA-03: one unit with everything its settings page shows. */
export async function getUnit(ctx: AuthContext, unitId: string): Promise<UnitDetail> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, 'admin.settings_view', { unitId, access: 'read', detail: true });
    const unit = await tx.unit.findUnique({ where: { id: unitId }, include: { branding: true } });
    if (!unit) throw notFound();
    const { rows } = await moduleStates(tx, [unitId]);
    const unitRows = rows(unitId);
    const branding = unit.branding;
    return {
      id: unit.id,
      type: unit.type,
      code: unit.code,
      codeFixed: unit.codeFixedAt !== null,
      name: unit.name,
      shortName: unit.shortName,
      status: displayStatus(unit.status, unitRows),
      version: unit.version,
      branding: {
        displayName: branding?.displayName ?? unit.name,
        colours: branding?.primaryColor && branding.accentColor ? { primary: branding.primaryColor, accent: branding.accentColor } : null,
        hasLogo: Boolean(branding?.logoFileId),
        version: branding?.version ?? null,
      },
      rows: unitRows,
      goLiveLog: await goLiveLog(tx, [unitId]),
      settings: { absenceColleagueDisplay: await getSetting(tx, ABSENCE_SETTINGS.colleagueDisplay, { unitId, at: ctx.now }) },
      releaseVersion: releaseVersion(),
      may: {
        edit: await can(tx, ctx, 'admin.units_manage', { unitId: null, access: 'write' }),
        manageModules: await can(tx, ctx, 'admin.modules_manage', { unitId, access: 'write' }),
        approveGoLive: await can(tx, ctx, 'admin.go_live_approve', { unitId, access: 'write' }),
        setUnitSettings: await can(tx, ctx, 'admin.settings_unit', { unitId, access: 'write' }),
      },
    };
  });
}

export interface RolloutView {
  units: { id: string; code: string; shortName: string; type: 'HOTEL' | 'CENTRAL'; rows: ModuleRowView[]; mayApprove: boolean }[];
  goLiveLog: GoLiveLogEntry[];
  releaseVersion: string;
}

/** SA-17: module rows × units, and the go-live log. */
export async function rollout(ctx: AuthContext): Promise<RolloutView> {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, 'admin.settings_view', { unitId: 'ANY', access: 'read' });
    const ids = await unitsWith(tx, ctx, 'admin.settings_view');
    const units = await tx.unit.findMany({
      where: { id: { in: ids }, status: { not: 'ARCHIVED' } },
      orderBy: [{ type: 'asc' }, { sortOrder: 'asc' }, { code: 'asc' }],
    });
    const { rows } = await moduleStates(tx, ids);
    return {
      units: await inOrder(
        units.map((u) => async () => ({
          id: u.id,
          code: u.code,
          shortName: u.shortName,
          type: u.type,
          rows: rows(u.id),
          mayApprove: await can(tx, ctx, 'admin.go_live_approve', { unitId: u.id, access: 'write' }),
        })),
      ),
      goLiveLog: await goLiveLog(tx, ids),
      releaseVersion: releaseVersion(),
    };
  });
}

// ── Master data and branding ────────────────────────────────────────────────

/** Everyone whose grants reach beyond named hotels sees a new unit at once (their grant cache is per rights version). */
async function bumpWideScopeHolders(tx: Tx, now: Date): Promise<void> {
  const active = {
    validFrom: { lte: now },
    AND: [{ OR: [{ validTo: null }, { validTo: { gt: now } }] }],
    scopeType: { not: 'UNIT' as const },
  };
  const [assignments, overrides] = await inOrder([
    () => tx.roleAssignment.findMany({ where: { ...active, endedAt: null }, select: { userId: true } }),
    () => tx.permissionOverride.findMany({ where: { ...active, revokedAt: null }, select: { userId: true } }),
  ]);
  const userIds = [...new Set([...assignments, ...overrides].map((r) => r.userId))];
  if (userIds.length > 0) await tx.user.updateMany({ where: { id: { in: userIds } }, data: { rightsVersion: { increment: 1 } } });
}

export interface NewHotelInput {
  code: string;
  name: string;
  shortName: string;
}

/**
 * D-5: a hotel without the assistant. It starts in Setup with every module off; hr and tasks in Test.
 * PUT semantics: the same id again returns the existing unit.
 */
export async function createHotel(ctx: AuthContext, id: string, input: NewHotelInput): Promise<UnitDetail> {
  if (!/^[A-Z]{3}$/.test(input.code)) throw validation('code', 'format', 'The code is three capital letters.');
  await withScope(scopeOf(ctx), (tx) => authorize(tx, ctx, 'admin.units_manage', { unitId: null, access: 'write' }));
  await withScope(systemScope('units.create'), async (tx) => {
    // The new unit isn't in the actor's scope yet, so it is written in system scope after the check above.
    const existing = await tx.unit.findUnique({ where: { id }, select: { id: true } });
    if (existing) return;
    if (await tx.unit.findUnique({ where: { code: input.code }, select: { id: true } })) {
      throw new AppError('UNIT_CODE_TAKEN', 409, 'Another unit already uses this code.', [
        { field: 'code', code: 'taken', message: 'Another unit already uses this code.' },
      ]);
    }
    const actor = actorOf(ctx);
    await tx.unit.create({
      data: {
        id,
        type: 'HOTEL',
        code: input.code,
        name: input.name,
        shortName: input.shortName,
        status: 'SETUP',
        createdById: ctx.principal.userId,
        updatedById: ctx.principal.userId,
      },
    });
    await tx.unitBranding.create({ data: { id: newId(), unitId: id, displayName: input.name, createdById: ctx.principal.userId } });
    for (const module of ['hr', 'tasks'] as const) {
      await tx.unitModule.create({ data: { id: newId(), unitId: id, module, stage: 'TEST', createdById: ctx.principal.userId } });
    }
    await bumpWideScopeHolders(tx, ctx.now);
    await writeAudit(tx, actor, {
      unitId: id,
      module: AUDIT_MODULE,
      entityType: 'Unit',
      entityId: id,
      action: 'CREATE',
      changes: [
        { field: 'code', old: null, new: input.code },
        { field: 'name', old: null, new: input.name },
        { field: 'shortName', old: null, new: input.shortName },
      ],
    });
  }).catch((error: unknown) => {
    // X-19: the same hotel sent twice at once: the second finds the first. Another unique rule is the code.
    if (isSameId(error)) return;
    if (isUniqueViolation(error))
      throw new AppError('UNIT_CODE_TAKEN', 409, 'Another unit already uses this code.', [
        { field: 'code', code: 'taken', message: 'Another unit already uses this code.' },
      ]);
    throw error;
  });
  // A fresh context: the creator's grants now include the new unit.
  return getUnit(await buildAuthContext(ctx.principal.userId, { sessionId: ctx.sessionId }), id);
}

export interface UnitUpdate {
  version: number;
  name?: string;
  shortName?: string;
  /** Only while the code isn't fixed by a first process number. */
  code?: string;
  /** null = back to the group colours. */
  colours?: { primary: string; accent: string } | null;
}

/** SA-03 "Edit settings": name, code, colours. */
export async function updateUnit(ctx: AuthContext, unitId: string, input: UnitUpdate): Promise<UnitDetail> {
  await withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, 'admin.settings_view', { unitId, access: 'read', detail: true });
    await authorize(tx, ctx, 'admin.units_manage', { unitId: null, access: 'write' });
    await lockUnit(tx, unitId);
    const unit = await tx.unit.findUnique({ where: { id: unitId }, include: { branding: true } });
    if (!unit) throw notFound();
    if (unit.version !== input.version) throw new AppError('VERSION_CONFLICT', 409, 'Someone else changed this hotel meanwhile.');
    if (unit.status === 'ARCHIVED') throw invalidState('An archived unit cannot be changed.');
    const changes: { field: string; old: unknown; new: unknown }[] = [];
    const data: Record<string, unknown> = {};
    for (const field of ['name', 'shortName', 'code'] as const) {
      const value = input[field];
      if (value !== undefined && value !== unit[field]) {
        data[field] = value;
        changes.push({ field, old: unit[field], new: value });
      }
    }
    if (data.code !== undefined) {
      if (!/^[A-Z]{3}$/.test(data.code as string)) throw validation('code', 'format', 'The code is three capital letters.');
      if (unit.codeFixedAt) throw new AppError('UNIT_CODE_FIXED', 409, 'The code is in process numbers and can no longer change.');
      // Review 05 fixes: the unique key on the code decides (its refusal is turned into "taken" below); the
      // other units are not read on a second connection while this transaction holds one.
    }
    const primary = input.colours === undefined ? (unit.branding?.primaryColor ?? null) : (input.colours?.primary ?? null);
    const accent = input.colours === undefined ? (unit.branding?.accentColor ?? null) : (input.colours?.accent ?? null);
    const coloursChanged =
      input.colours !== undefined && (primary !== (unit.branding?.primaryColor ?? null) || accent !== (unit.branding?.accentColor ?? null));
    // The unit's version covers its colours too: a colour change alone makes an older edit stale.
    if (Object.keys(data).length > 0 || coloursChanged) {
      await tx.unit.update({
        where: { id: unitId },
        data: { ...data, version: { increment: 1 }, updatedById: ctx.principal.userId },
      });
    }
    if (input.colours !== undefined || data.name !== undefined) {
      if (coloursChanged) {
        changes.push({
          field: 'colours',
          old: unit.branding?.primaryColor ? [unit.branding.primaryColor, unit.branding.accentColor] : null,
          new: primary ? [primary, accent] : null,
        });
      }
      const displayName = (data.name as string | undefined) ?? unit.branding?.displayName ?? unit.name;
      if (unit.branding) {
        await tx.unitBranding.update({
          where: { id: unit.branding.id },
          data: { displayName, primaryColor: primary, accentColor: accent, version: { increment: 1 }, updatedById: ctx.principal.userId },
        });
      } else {
        await tx.unitBranding.create({
          data: { id: newId(), unitId, displayName, primaryColor: primary, accentColor: accent, createdById: ctx.principal.userId },
        });
      }
    }
    if (changes.length > 0) {
      await writeAudit(tx, actorOf(ctx), { unitId, module: AUDIT_MODULE, entityType: 'Unit', entityId: unitId, action: 'UPDATE', changes });
    }
  }).catch((error: unknown) => {
    if (isUniqueViolation(error) && violatedConstraint(error).includes('units_code_key'))
      throw new AppError('UNIT_CODE_TAKEN', 409, 'Another unit already uses this code.', [
        { field: 'code', code: 'taken', message: 'Another unit already uses this code.' },
      ]);
    throw error;
  });
  return getUnit(ctx, unitId);
}

// ── Module stages ────────────────────────────────────────────────────────────

const ALLOWED: Record<Stage, Stage[]> = {
  OFF: ['TEST'],
  TEST: ['PILOT', 'OFF'],
  PILOT: ['TEST', 'OFF'],
  // Withdrawing production (M-10): back to the pilot, or off.
  PRODUCTION: ['PILOT', 'OFF'],
};

export interface StageChange {
  /** The stage the person saw; a different current stage means someone else changed it. */
  from: Stage;
  to: Exclude<Stage, 'PRODUCTION'> | 'PRODUCTION';
  reason?: string;
}

async function currentRowStage(tx: Tx, unitId: string, row: ModuleRow) {
  const states = await tx.unitModule.findMany({ where: { unitId, module: { in: [...row.modules] } } });
  const first = states.find((s) => s.module === row.modules[0]);
  const stage: Stage = first?.stage ?? (row.neverOff ? 'PRODUCTION' : 'OFF');
  return { states, stage, firstId: first?.id ?? null };
}

/** SA-03 switch and row menu: Off ↔ Test ↔ Pilot, and withdrawing production (M-5, M-7, M-15…M-17). */
export async function setModuleRowStage(ctx: AuthContext, unitId: string, rowKey: string, change: StageChange): Promise<UnitDetail> {
  const row = moduleRow(rowKey);
  if (!row) throw notFound();
  await withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, 'admin.modules_manage', { unitId, access: 'write', detail: true });
    await lockUnit(tx, unitId);
    const unit = await tx.unit.findUnique({ where: { id: unitId }, select: { status: true } });
    if (!unit) throw notFound();
    if (unit.status === 'ARCHIVED') throw invalidState('An archived unit cannot be changed.');
    if (change.to === 'PRODUCTION') {
      throw new AppError('GO_LIVE_RECORD_REQUIRED', 422, 'Production needs an approval under Rollout & go-live.');
    }
    if (change.to === 'OFF' && row.neverOff) throw new AppError('MODULE_ALWAYS_ON', 422, 'This module cannot be switched off.');
    const reason = change.reason?.trim();
    if (change.to === 'OFF' && !reason) {
      throw new AppError('REASON_REQUIRED', 422, 'Please give a reason.', [{ field: 'reason', code: 'required', message: 'Required' }]);
    }
    const { states, stage, firstId } = await currentRowStage(tx, unitId, row);
    if (stage !== change.from) throw new AppError('VERSION_CONFLICT', 409, 'Someone else changed this module meanwhile.');
    if (!ALLOWED[stage].includes(change.to)) throw invalidState(`A module cannot go from ${stage} to ${change.to}.`);

    // L-1 (review 01, F-12): an approval whose date has not come is taken back by any manual change.
    const pending = stage === 'PRODUCTION' ? [] : states.flatMap((s) => (s.currentGoLiveId ? [s.currentGoLiveId] : []));
    if (pending.length > 0) await cancelApprovals(tx, ctx, unitId, row, pending);

    let entityId = firstId;
    for (const module of row.modules) {
      const existing = states.find((s) => s.module === module);
      // Any manual change cancels an approval whose date hasn't come yet (D-4).
      const data = {
        stage: change.to,
        stageSince: ctx.now,
        currentGoLiveId: null,
        updatedById: ctx.principal.userId,
        version: { increment: 1 },
      };
      if (existing) {
        // Written only where the row is still what was read above (plan rule C-2; review 02, F-07).
        const written = await tx.unitModule.updateMany({ where: { id: existing.id, stage: existing.stage }, data });
        if (written.count !== 1) throw new AppError('VERSION_CONFLICT', 409, 'Someone else changed this module meanwhile.');
      } else {
        const id = newId();
        entityId ??= id;
        await tx.unitModule.create({
          data: {
            id,
            unitId,
            module,
            stage: change.to,
            stageSince: ctx.now,
            createdById: ctx.principal.userId,
            updatedById: ctx.principal.userId,
          },
        });
      }
    }
    await writeAudit(tx, actorOf(ctx), {
      unitId,
      module: AUDIT_MODULE,
      entityType: 'UnitModule',
      entityId: entityId ?? unitId,
      action: 'STATUS_CHANGE',
      changes: [
        { field: 'row', old: null, new: row.key },
        { field: 'stage', old: stage, new: change.to },
      ],
      ...(reason ? { reason } : {}),
    });
    if (pending.length > 0) await backToSetupIfNothingWasLive(tx, ctx, unitId);
  });
  // Review 10 F-09 (D-3): switching the time clock off closes the hotel's open sessions as the portal, marked.
  if (change.to === 'OFF' && row.modules.includes('time')) await closeSessionsOfSwitchedOff(unitId, ctx.now);
  return getUnit(ctx, unitId);
}

/**
 * Taking back approvals that wait for their date. Go-live records are never changed, so the
 * cancellation is an audit entry that names them (the go-live log reads it). The parallel run that
 * was planned with the approval never started: it is marked cancelled.
 */
async function cancelApprovals(tx: Tx, ctx: AuthContext, unitId: string, row: ModuleRow, recordIds: string[]): Promise<void> {
  const records = await tx.goLiveRecord.findMany({
    where: { id: { in: recordIds }, unitId },
    select: { id: true, effectiveDate: true, parallelRunId: true },
  });
  const [first] = records;
  if (!first) return;
  const runIds = records.flatMap((r) => (r.parallelRunId ? [r.parallelRunId] : []));
  // Every run of the approval that is not marked cancelled yet, also one that was ended before its first
  // day (review 03, F-20): the approval's day is still to come, so its run never ran and keeps no days.
  for (const run of await tx.moduleParallelRun.findMany({ where: { id: { in: runIds }, unitId, cancelledAt: null } })) {
    await tx.moduleParallelRun.update({
      where: { id: run.id },
      data: {
        // Marked cancelled: it never ran and keeps no days. `endedOn` is set too, so nothing offers it
        // for ending and it is not reported as running.
        cancelledAt: ctx.now,
        endedOn: run.startsOn,
        endedById: ctx.principal.userId,
        updatedById: ctx.principal.userId,
        note: 'Approval taken back before its date',
        version: { increment: 1 },
      },
    });
  }
  await writeAudit(tx, actorOf(ctx), {
    unitId,
    module: AUDIT_MODULE,
    entityType: 'GoLiveRecord',
    entityId: first.id,
    action: 'RETURN',
    changes: [
      { field: 'row', old: null, new: row.key },
      { field: 'records', old: records.map((r) => r.id), new: null },
      { field: 'effectiveDate', old: dayOf(first.effectiveDate), new: null },
    ],
  });
}

/** L-3 (decided 20 Nov 2026): a hotel in which nothing ever went live and nothing waits is in Setup again. */
async function backToSetupIfNothingWasLive(tx: Tx, ctx: AuthContext, unitId: string): Promise<void> {
  const unit = await tx.unit.findUnique({ where: { id: unitId }, select: { status: true, type: true } });
  if (unit?.status !== 'ACTIVE' || unit.type !== 'HOTEL') return;
  // Only if an approval made it active: the last status change on record is Setup → Active. A hotel
  // that was active from the start (the first hotel) has none and stays as it is.
  const lastChange = await tx.auditEntry.findFirst({
    where: { unitId, module: AUDIT_MODULE, entityType: 'Unit', entityId: unitId, action: 'STATUS_CHANGE' },
    orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
    select: { changes: true },
  });
  const status = ((lastChange?.changes ?? []) as { field: string; old?: unknown; new?: unknown }[]).find((c) => c.field === 'status');
  if (status?.old !== 'SETUP' || status.new !== 'ACTIVE') return;
  // Approvals that were taken back never were live, whatever their date (review 02, F-08).
  const takenBack = (
    await tx.auditEntry.findMany({
      where: { unitId, module: AUDIT_MODULE, entityType: 'GoLiveRecord', action: 'RETURN' },
      select: { changes: true },
    })
  ).flatMap((entry) => {
    const ids = ((entry.changes ?? []) as { field: string; old?: unknown }[]).find((c) => c.field === 'records')?.old;
    return Array.isArray(ids) ? ids.map(String) : [];
  });
  const today = dateOnly(berlinDate(ctx.now));
  const everLive = await tx.goLiveRecord.count({ where: { unitId, effectiveDate: { lte: today }, id: { notIn: takenBack } } });
  const waiting = await tx.unitModule.count({ where: { unitId, currentGoLiveId: { not: null } } });
  const live = await tx.unitModule.count({ where: { unitId, stage: 'PRODUCTION' } });
  if (everLive > 0 || waiting > 0 || live > 0) return;
  await tx.unit.update({ where: { id: unitId }, data: { status: 'SETUP', version: { increment: 1 }, updatedById: ctx.principal.userId } });
  await writeAudit(tx, actorOf(ctx), {
    unitId,
    module: AUDIT_MODULE,
    entityType: 'Unit',
    entityId: unitId,
    action: 'STATUS_CHANGE',
    changes: [{ field: 'status', old: 'ACTIVE', new: 'SETUP' }],
  });
}

// ── Go-live and parallel runs ────────────────────────────────────────────────

export interface GoLiveInput {
  rows: string[];
  /** YYYY-MM-DD, today or later (Berlin). */
  effectiveDate: string;
  parallelRun?: { legacySystem: string; plannedEndOn: string };
  note?: string;
}

/** SA-17 / SA-03 "Approve for production": one approval, several module rows (M-6, M-18…M-20). */
export async function approveGoLive(ctx: AuthContext, unitId: string, input: GoLiveInput): Promise<UnitDetail> {
  const today = berlinDate(ctx.now);
  if (input.effectiveDate < today) throw validation('effectiveDate', 'in_past', 'The date cannot be in the past.');
  if (input.parallelRun && input.parallelRun.plannedEndOn <= input.effectiveDate) {
    throw validation('parallelRun.plannedEndOn', 'before_start', 'The parallel run must end after the go-live date.');
  }
  const rows = [...new Set(input.rows)].map((key) => moduleRow(key));
  if (rows.length === 0 || rows.some((r) => !r)) throw validation('rows', 'invalid', 'Choose at least one module.');

  await withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, 'admin.go_live_approve', { unitId, access: 'write', detail: true });
    await lockUnit(tx, unitId);
    const unit = await tx.unit.findUnique({ where: { id: unitId }, select: { status: true } });
    if (!unit) throw notFound();
    if (unit.status === 'ARCHIVED') throw invalidState('An archived unit cannot go live.');
    const actor = actorOf(ctx);
    const effective = dateOnly(input.effectiveDate);
    const immediate = input.effectiveDate === today;

    for (const row of rows as ModuleRow[]) {
      const { states, stage } = await currentRowStage(tx, unitId, row);
      if (stage !== 'TEST' && stage !== 'PILOT') throw invalidState('Only modules in test or pilot can be approved for production.');
      if (states.some((s) => s.currentGoLiveId)) throw invalidState('This module already has an approval waiting for its date.');
      if (input.parallelRun) {
        // The days a run really covered or is planned to cover: from its start to its end, or to its
        // planned end while it runs. The database holds the same rule (review 01, F-12).
        const plannedEnd = dateOnly(input.parallelRun.plannedEndOn);
        const runs = await tx.moduleParallelRun.findMany({
          where: { unitId, module: { in: [...row.modules] }, cancelledAt: null, startsOn: { lte: plannedEnd } },
          select: { endedOn: true, plannedEndOn: true },
        });
        if (runs.some((run) => (run.endedOn ?? run.plannedEndOn) >= effective)) throw overlap();
      }
      let firstRecordId: string | null = null;
      for (const module of row.modules) {
        const runId = input.parallelRun ? newId() : null;
        if (input.parallelRun && runId) {
          await tx.moduleParallelRun.create({
            data: {
              id: runId,
              unitId,
              module,
              legacySystem: input.parallelRun.legacySystem,
              startsOn: effective,
              plannedEndOn: dateOnly(input.parallelRun.plannedEndOn),
              createdById: ctx.principal.userId,
              updatedById: ctx.principal.userId,
            },
          });
        }
        const recordId = newId();
        firstRecordId ??= recordId;
        await tx.goLiveRecord.create({
          data: {
            id: recordId,
            unitId,
            module,
            effectiveDate: effective,
            approvedById: ctx.principal.userId,
            approvedAt: ctx.now,
            releaseVersion: releaseVersion(),
            parallelRunId: runId,
            note: input.note ?? null,
          },
        });
        const state = states.find((s) => s.module === module);
        const data = {
          currentGoLiveId: recordId,
          ...(immediate ? { stage: 'PRODUCTION' as const, stageSince: ctx.now } : {}),
          updatedById: ctx.principal.userId,
        };
        if (state) await tx.unitModule.update({ where: { id: state.id }, data: { ...data, version: { increment: 1 } } });
        else {
          await tx.unitModule.create({
            data: { id: newId(), unitId, module, stage: immediate ? 'PRODUCTION' : stage, ...data, createdById: ctx.principal.userId },
          });
        }
      }
      await writeAudit(tx, actor, {
        unitId,
        module: AUDIT_MODULE,
        entityType: 'GoLiveRecord',
        entityId: firstRecordId ?? unitId,
        action: 'APPROVE',
        changes: [
          { field: 'row', old: null, new: row.key },
          { field: 'effectiveDate', old: null, new: input.effectiveDate },
          { field: 'releaseVersion', old: null, new: releaseVersion() },
          ...(input.parallelRun
            ? [{ field: 'parallelRun', old: null, new: `${input.parallelRun.legacySystem} → ${input.parallelRun.plannedEndOn}` }]
            : []),
        ],
      });
    }
    if (unit.status === 'SETUP') {
      await tx.unit.update({
        where: { id: unitId },
        data: { status: 'ACTIVE', version: { increment: 1 }, updatedById: ctx.principal.userId },
      });
      // Recorded, because only a hotel that an approval made active goes back to Setup when that
      // approval is taken back (L-3; review 02, F-08).
      await writeAudit(tx, actor, {
        unitId,
        module: AUDIT_MODULE,
        entityType: 'Unit',
        entityId: unitId,
        action: 'STATUS_CHANGE',
        changes: [{ field: 'status', old: 'SETUP', new: 'ACTIVE' }],
      });
    }
  }).catch((error: unknown) => {
    // The database's own overlap rule, should the check above ever miss a case: never a server error.
    if (raisedByDatabase(error, 'module_parallel_runs_no_overlap')) throw overlap();
    throw error;
  });
  return getUnit(ctx, unitId);
}

/** Job modules.activate-go-live (00:00 Berlin): approvals whose date has come switch to Production (D-4). */
export async function activateDueGoLives(now = new Date()): Promise<{ activated: number }> {
  const today = dateOnly(berlinDate(now));
  return withScope(systemScope('modules.activate-go-live'), async (tx) => {
    let activated = 0;
    const due = await tx.unitModule.findMany({
      // L-2: never a module that is switched off, whatever it still points to.
      where: { stage: { in: ['TEST', 'PILOT'] }, currentGoLive: { effectiveDate: { lte: today } } },
      select: { id: true, unitId: true, module: true, stage: true, currentGoLiveId: true },
      orderBy: [{ unitId: 'asc' }, { module: 'asc' }],
    });
    for (const row of due) {
      // The job takes the hotel's lock like every manual change (review 02, F-07), then writes
      // only if nobody changed the row since it was read (a switch-off or a withdrawn approval wins).
      await lockUnit(tx, row.unitId);
      const switched = await tx.unitModule.updateMany({
        where: { id: row.id, stage: row.stage, currentGoLiveId: row.currentGoLiveId },
        data: { stage: 'PRODUCTION', stageSince: now, version: { increment: 1 } },
      });
      if (switched.count !== 1) continue;
      activated += 1;
      await writeAudit(tx, SYSTEM_ACTOR, {
        unitId: row.unitId,
        module: AUDIT_MODULE,
        entityType: 'UnitModule',
        entityId: row.id,
        action: 'STATUS_CHANGE',
        changes: [
          { field: 'row', old: null, new: rowOfModule(row.module)?.key ?? row.module },
          { field: 'stage', old: row.stage, new: 'PRODUCTION' },
        ],
      });
    }
    return { activated };
  });
}

/** SA-03 "End parallel run" (M-9, M-21): ends the row's runs together. */
export async function endParallelRuns(
  ctx: AuthContext,
  unitId: string,
  input: { runIds: string[]; endedOn: string; reason: string },
): Promise<UnitDetail> {
  const reason = input.reason.trim();
  if (!reason)
    throw new AppError('REASON_REQUIRED', 422, 'Please give a reason.', [{ field: 'reason', code: 'required', message: 'Required' }]);
  await withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, 'admin.modules_manage', { unitId, access: 'write', detail: true });
    await lockUnit(tx, unitId);
    const unit = await tx.unit.findUnique({ where: { id: unitId }, select: { status: true } });
    if (unit?.status === 'ARCHIVED') throw invalidState('An archived unit cannot be changed.');
    const runs = await tx.moduleParallelRun.findMany({ where: { id: { in: input.runIds }, unitId } });
    const [firstRun] = runs;
    if (!firstRun || runs.length !== input.runIds.length) throw notFound();
    if (runs.some((r) => r.endedOn !== null)) throw invalidState('This parallel run has already ended.');
    const endedOn = dateOnly(input.endedOn);
    if (runs.some((r) => endedOn < r.startsOn)) throw validation('endedOn', 'before_start', 'The end cannot be before the start.');
    for (const run of runs) {
      await tx.moduleParallelRun.update({
        where: { id: run.id },
        data: { endedOn, endedById: ctx.principal.userId, updatedById: ctx.principal.userId, version: { increment: 1 } },
      });
    }
    await writeAudit(tx, actorOf(ctx), {
      unitId,
      module: AUDIT_MODULE,
      entityType: 'ModuleParallelRun',
      entityId: firstRun.id,
      action: 'STATUS_CHANGE',
      changes: [
        { field: 'row', old: null, new: rowOfModule(firstRun.module)?.key ?? firstRun.module },
        { field: 'endedOn', old: null, new: input.endedOn },
      ],
      reason,
    });
  });
  return getUnit(ctx, unitId);
}
