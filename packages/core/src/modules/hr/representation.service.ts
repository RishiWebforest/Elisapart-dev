// Representation (build step 3, part 3; docs/plans/employees.md, rules RE-1 to RE-6, RS-1, RS-2). A person
// has a fixed substitute per hotel (RE-1); a representation runs for a period, started by hand now and by an
// approved absence from step 7 (RE-2). While it runs, the rights engine gives the substitute the person's
// delegable rights in that hotel (RE-3, `engine/load.ts`); the person's open tasks are listed for the
// substitute, who takes them over one by one (RE-4). When it ends, the person gets a return summary when
// something happened (RS-1), shown before Home until confirmed (RS-2).
import { openAssignment } from '../../platform/rights/visibility';
import { withScope, systemScope, type Tx } from '../../db/scope';
import { SYSTEM_ACTOR, type Actor } from '../../platform/actor';
import { writeAudit } from '../../platform/audit/audit.service';
import { berlinDate } from '../../platform/dates';
import { AppError } from '../../platform/errors';
import { captureError } from '../../platform/error-log/capture';
import { logger } from '../../platform/logger';
import { newId } from '../../platform/ids';
import { lockPerson } from '../../platform/locks';
import { isUuid } from '../../platform/lists';
import { notifyOnce } from '../../platform/notifications/notify';
import { sameIdAgain } from '../../platform/same-id';
import { authorize, can } from '../../platform/rights/engine/authorize';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';
import { HR_SETTINGS } from '../../platform/settings/catalogue';
import { getSetting } from '../../platform/settings/settings.service';
import { raisedByDatabase } from '../../db/conflicts';
import { loadVisible } from './employees.service';
import { invalidState, notFound, validation, versionConflict } from './shared';
import { worksInUnit } from '../../platform/rights/works-in';

const MANAGE = 'admin.substitutes_manage';
const SENSITIVE_GRANT = 'admin.delegation_sensitive_grant';
const readOnly = () => new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
const overlap = () =>
  new AppError('PERIOD_OVERLAP', 409, 'There is one already in that period.', [
    { field: 'validFrom', code: 'overlap', message: 'Overlaps' },
  ]);

/** AUTH-17: what a substitute never gets, shown on ADM-24 as "excluded". */
export const EXCLUDED_AREAS = ['personal-documents', 'payroll-documents', 'employee-master-data', 'rights-administration'] as const;

export interface PersonRef {
  userId: string;
  name: string;
}

export interface FixedSubstituteView {
  id: string;
  substitute: PersonRef;
  validFrom: string;
  validTo: string | null;
  coversTasksAndApprovals: boolean;
  version: number;
}

export interface RepresentationView {
  id: string;
  principal: PersonRef;
  substitute: PersonRef;
  startsAt: string;
  endsAt: string | null;
  status: 'SCHEDULED' | 'ACTIVE' | 'ENDED' | 'CANCELLED';
  takenOver: number;
  version: number;
}

export interface RepresentationPage {
  employeeId: string;
  /** The person's account; without one, nobody can stand in for them. */
  principal: PersonRef | null;
  unitId: string;
  fixed: FixedSubstituteView | null;
  representations: RepresentationView[];
  excluded: readonly string[];
  /** F-22: the reader does not see the person's home hotel; the tab shows no actions there. */
  managedElsewhere: boolean;
  may: { manage: boolean; sensitiveGrant: boolean };
}

const nameOf = (user: { id: string; displayName: string }): PersonRef => ({ userId: user.id, name: user.displayName });
const dayOf = (date: Date) => date.toISOString().slice(0, 10);
const people = { select: { id: true, displayName: true } } as const;
/** How many people the substitute picker offers at once (ADM-24); a search finds the others. */
const PICKER_SIZE = 30;

/** RE-1, RE-6, review 05 F-06: an internal, active colleague of the hotel for the whole period. */
const worksIn = (tx: Tx, userId: string, unitId: string, from: Date, until: Date | null = null) =>
  worksInUnit(tx, userId, unitId, from, until);

/**
 * The person's account and home hotel (E-1). F-22: representation is kept in the home hotel; a reader who
 * sees the person only through another hotel gets `unitId: null` (the tab without actions), and a change
 * from them answers "managed by the home hotel".
 */
async function principalOf(tx: Tx, ctx: AuthContext, employeeId: string) {
  const employee = await loadVisible(tx, ctx, employeeId);
  const home = employee.assignments.find((row) => row.isHome) ?? null;
  const user = await tx.user.findFirst({ where: { employeeId }, ...people });
  return { employee, unitId: home?.unitId ?? null, user };
}

const elsewhere = () => new AppError('RECORD_OUT_OF_SCOPE', 403, 'This is managed by the person’s home hotel.');

/** The home hotel for a change; refused for a reader outside it. */
async function homeFor(tx: Tx, ctx: AuthContext, employeeId: string) {
  const found = await principalOf(tx, ctx, employeeId);
  if (!found.unitId) throw elsewhere();
  return { ...found, unitId: found.unitId };
}

/** A fixed-substitute entry that counts: not withdrawn. */
const notWithdrawn = { withdrawnAt: null } as const;

const representationSelect = {
  id: true,
  startsAt: true,
  endsAt: true,
  status: true,
  version: true,
  principal: people,
  substitute: people,
  _count: { select: { items: { where: { kind: 'TAKEN_OVER' as const } } } },
} as const;
type RepresentationRow = Awaited<ReturnType<Tx['representation']['findMany']>>[number] & {
  principal: { id: string; displayName: string };
  substitute: { id: string; displayName: string };
  _count: { items: number };
};
const viewOf = (row: RepresentationRow): RepresentationView => ({
  id: row.id,
  principal: nameOf(row.principal),
  substitute: nameOf(row.substitute),
  startsAt: row.startsAt.toISOString(),
  endsAt: row.endsAt?.toISOString() ?? null,
  status: row.status,
  takenOver: row._count.items,
  version: row.version,
});

/** ADM-24: the fixed substitute and the representations of a person in their home hotel. */
export async function representationOf(ctx: AuthContext, employeeId: string): Promise<RepresentationPage> {
  if (!isUuid(employeeId)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const found = await principalOf(tx, ctx, employeeId);
    const { user } = found;
    // F-36: the tab is read with the right the plan names, in the home hotel.
    await authorize(tx, ctx, MANAGE, { unitId: found.unitId ?? 'ANY', access: 'read' });
    if (!found.unitId)
      return {
        employeeId,
        principal: user ? nameOf(user) : null,
        unitId: '',
        fixed: null,
        representations: [],
        excluded: EXCLUDED_AREAS,
        managedElsewhere: true,
        may: { manage: false, sensitiveGrant: false },
      };
    const unitId = found.unitId;
    const manage = !ctx.viewAs && (await can(tx, ctx, MANAGE, { unitId, access: 'write' }));
    const sensitiveGrant = !ctx.viewAs && (await can(tx, ctx, SENSITIVE_GRANT, { unitId, access: 'write' }));
    if (!user)
      return {
        employeeId,
        principal: null,
        unitId,
        fixed: null,
        representations: [],
        excluded: EXCLUDED_AREAS,
        managedElsewhere: false,
        may: { manage, sensitiveGrant },
      };
    const today = new Date(`${berlinDate(ctx.now)}T00:00:00Z`);
    const fixed = await tx.fixedSubstitute.findFirst({
      where: { unitId, principalUserId: user.id, ...notWithdrawn, OR: [{ validTo: null }, { validTo: { gt: today } }] },
      orderBy: { validFrom: 'asc' },
      include: { substitute: people },
    });
    const rows = (await tx.representation.findMany({
      where: { unitId, principalUserId: user.id },
      orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
      take: 20,
      select: representationSelect,
    })) as unknown as RepresentationRow[];
    return {
      employeeId,
      principal: nameOf(user),
      unitId,
      fixed: fixed
        ? {
            id: fixed.id,
            substitute: nameOf(fixed.substitute),
            validFrom: dayOf(fixed.validFrom),
            validTo: fixed.validTo ? dayOf(fixed.validTo) : null,
            coversTasksAndApprovals: fixed.coversTasksAndApprovals,
            version: fixed.version,
          }
        : null,
      representations: rows.map(viewOf),
      excluded: EXCLUDED_AREAS,
      managedElsewhere: false,
      may: { manage, sensitiveGrant },
    };
  });
}

/** ADM-24 picker: the people who work in the person's home hotel (RE-1), by name. */
export async function substituteCandidates(ctx: AuthContext, employeeId: string, q: string | null): Promise<PersonRef[]> {
  if (!isUuid(employeeId)) throw notFound();
  return withScope(scopeOf(ctx), async (tx) => {
    const { unitId, user } = await homeFor(tx, ctx, employeeId);
    await authorize(tx, ctx, MANAGE, { unitId, access: 'write' });
    // F-36: the picker offers only whom the server accepts: an active internal colleague of the hotel
    // today (F-06), not the person, not the reader (decision 5c).
    // Review 09, F-06 (fixes decision 1): the hotel's own people first (a role in this hotel), then those whose
    // role over several hotels covers it, each by name, 30 in all. Accounts with group-wide roles (the Super
    // Admins among them) also work in the hotel by `worksIn`, but they no longer push a colleague of the hotel off
    // the list; a search finds everyone, as before.
    const excluded = [ctx.principal.userId, ...(user ? [user.id] : [])];
    const ask = (reach: Record<string, unknown>, notIn: string[], take: number) =>
      tx.user.findMany({
        where: {
          status: 'ACTIVE',
          kind: 'INTERNAL',
          id: { notIn },
          // Review 07, F-17: a role that ends on a later day counts, as in `worksIn` (`openAssignment`).
          roleAssignments: { some: { ...openAssignment(ctx.now), ...reach } },
          ...(q ? { displayName: { contains: q, mode: 'insensitive' as const } } : {}),
        },
        orderBy: [{ displayName: 'asc' }, { id: 'asc' }],
        take,
        ...people,
      });
    const accepted: PersonRef[] = [];
    const own = await ask({ scopeUnitId: unitId }, excluded, PICKER_SIZE);
    for (const row of own) if (await worksIn(tx, row.id, unitId, ctx.now)) accepted.push(nameOf(row));
    if (accepted.length < PICKER_SIZE) {
      const wide = await ask(
        { scopeType: { in: ['ALL_HOTELS', 'GROUP_WIDE', 'UNIT_GROUP'] } },
        [...excluded, ...own.map((row) => row.id)],
        PICKER_SIZE,
      );
      for (const row of wide) {
        if (accepted.length >= PICKER_SIZE) break;
        if (await worksIn(tx, row.id, unitId, ctx.now)) accepted.push(nameOf(row));
      }
    }
    return accepted;
  });
}

export interface FixedSubstituteInput {
  employeeId: string;
  substituteUserId: string;
  validFrom: string;
  coversTasksAndApprovals: boolean;
  reason?: string | null;
}

/** RE-1: the fixed substitute of a person in their home hotel, from a day; one at a time. */
export async function setFixedSubstitute(ctx: AuthContext, id: string, input: FixedSubstituteInput): Promise<RepresentationPage> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id) || !isUuid(input.employeeId) || !isUuid(input.substituteUserId)) throw notFound();
  if (input.validFrom < berlinDate(ctx.now)) throw validation('validFrom', 'past', 'Today or later.');
  await withScope(scopeOf(ctx), async (tx) => {
    const { unitId, user } = await homeFor(tx, ctx, input.employeeId);
    await authorize(tx, ctx, MANAGE, { unitId, access: 'write' });
    if (!user) throw invalidState('The person has no account.');
    const existing = await tx.fixedSubstitute.findUnique({ where: { id }, select: { principalUserId: true } });
    if (existing) {
      if (existing.principalUserId !== user.id) throw notFound();
      return;
    }
    if (input.substituteUserId === user.id) throw validation('substituteUserId', 'self', 'Someone else.');
    // Decision 5c (F-09): nobody names themselves as anyone's substitute.
    if (input.substituteUserId === ctx.principal.userId) throw validation('substituteUserId', 'self_named', 'Someone else names you.');
    if (
      !(await worksIn(
        tx,
        input.substituteUserId,
        unitId,
        new Date(Math.max(ctx.now.getTime(), new Date(`${input.validFrom}T00:00:00Z`).getTime())),
      ))
    ) {
      throw new AppError('SUBSTITUTE_NOT_IN_HOTEL', 422, 'The substitute does not work in this hotel.');
    }
    // A running fixed substitute ends where the new one starts; an entry from that day or later (one set
    // today, or one planned) is replaced: withdrawn (F-36).
    const from = new Date(`${input.validFrom}T00:00:00Z`);
    await tx.fixedSubstitute.updateMany({
      where: {
        unitId,
        principalUserId: user.id,
        ...notWithdrawn,
        validFrom: { lt: from },
        OR: [{ validTo: null }, { validTo: { gt: from } }],
      },
      data: { validTo: from, version: { increment: 1 } },
    });
    await tx.fixedSubstitute.updateMany({
      where: { unitId, principalUserId: user.id, ...notWithdrawn, validFrom: { gte: from } },
      data: { withdrawnAt: ctx.now, withdrawnById: ctx.principal.userId, version: { increment: 1 } },
    });
    await tx.fixedSubstitute.create({
      data: {
        id,
        unitId,
        principalUserId: user.id,
        substituteUserId: input.substituteUserId,
        coversTasksAndApprovals: input.coversTasksAndApprovals,
        validFrom: from,
        setById: ctx.principal.userId,
        reason: input.reason?.trim() || null,
      },
    });
    await writeAudit(tx, actorOf(ctx, unitId), {
      unitId,
      module: 'admin',
      entityType: 'FixedSubstitute',
      entityId: id,
      action: 'CREATE',
      changes: [
        { field: 'principal', old: null, new: user.id },
        { field: 'substitute', old: null, new: input.substituteUserId },
        { field: 'validFrom', old: null, new: input.validFrom },
      ],
    });
  }).catch((error: unknown) => {
    if (raisedByDatabase(error, 'fixed_substitutes_one')) throw overlap();
    // X-19: the same request twice at once is one entry; an id the scope hides is "not found".
    return sameIdAgain(error, () =>
      withScope(scopeOf(ctx), (tx) => tx.fixedSubstitute.findUnique({ where: { id }, select: { id: true } })),
    );
  });
  return representationOf(ctx, input.employeeId);
}

/** RE-1: the fixed substitute ends from a day (after its first day). */
export async function endFixedSubstitute(ctx: AuthContext, id: string, input: { version: number; validTo: string }): Promise<void> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id)) throw notFound();
  await withScope(scopeOf(ctx), async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM fixed_substitutes WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.fixedSubstitute.findUnique({ where: { id } });
    if (!row) throw notFound();
    await authorize(tx, ctx, MANAGE, { unitId: row.unitId, access: 'write' });
    if (row.version !== input.version) throw versionConflict();
    const today = berlinDate(ctx.now);
    if (input.validTo < today) throw validation('validTo', 'past', 'Today or later.');
    // F-36: an entry that has ended, or was withdrawn, is never opened again.
    if (row.withdrawnAt || (row.validTo && dayOf(row.validTo) <= today)) throw invalidState('This entry has ended.');
    if (row.validTo && input.validTo > dayOf(row.validTo)) throw validation('validTo', 'after_end', 'Not after its end.');
    const end = new Date(`${input.validTo}T00:00:00Z`);
    if (end < row.validFrom) throw validation('validTo', 'before_start', 'After the first day.');
    if (end.getTime() === row.validFrom.getTime()) {
      // Ending on its first day (set today, or planned for later): it is withdrawn.
      await tx.fixedSubstitute.update({
        where: { id },
        data: { withdrawnAt: ctx.now, withdrawnById: ctx.principal.userId, version: { increment: 1 } },
      });
    } else {
      await tx.fixedSubstitute.update({ where: { id }, data: { validTo: end, version: { increment: 1 } } });
    }
    await writeAudit(tx, actorOf(ctx, row.unitId), {
      unitId: row.unitId,
      module: 'admin',
      entityType: 'FixedSubstitute',
      entityId: id,
      action: end.getTime() === row.validFrom.getTime() ? 'STATUS_CHANGE' : 'UPDATE',
      changes:
        end.getTime() === row.validFrom.getTime()
          ? [{ field: 'status', old: 'SET', new: 'WITHDRAWN' }]
          : [{ field: 'validTo', old: row.validTo ? dayOf(row.validTo) : null, new: input.validTo }],
    });
  });
}

export interface RepresentationInput {
  employeeId: string;
  /** Left out: the fixed substitute. */
  substituteUserId?: string | null;
  startsAt: string;
  endsAt?: string | null;
}

const touchRights = (tx: Tx, userId: string) => tx.user.update({ where: { id: userId }, data: { rightsVersion: { increment: 1 } } });

/** RE-2: a representation by hand, for a period; it starts at once when its start has come. */
export async function startRepresentation(ctx: AuthContext, id: string, input: RepresentationInput): Promise<RepresentationPage> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id) || !isUuid(input.employeeId) || (input.substituteUserId && !isUuid(input.substituteUserId))) throw notFound();
  const startsAt = new Date(input.startsAt);
  const endsAt = input.endsAt ? new Date(input.endsAt) : null;
  if (Number.isNaN(startsAt.getTime())) throw validation('startsAt', 'invalid', 'A time');
  if (endsAt && (Number.isNaN(endsAt.getTime()) || endsAt <= startsAt)) throw validation('endsAt', 'before_start', 'After the start.');
  if (endsAt && endsAt <= ctx.now) throw validation('endsAt', 'past', 'In the future.');
  // Review 05 fixes, decision 14: a representation has an end, at most `representation.maxDays` after its start.
  if (!endsAt) throw validation('endsAt', 'required', 'An end date');
  await withScope(scopeOf(ctx), async (tx) => {
    const { unitId, user } = await homeFor(tx, ctx, input.employeeId);
    await authorize(tx, ctx, MANAGE, { unitId, access: 'write' });
    if (!user) throw invalidState('The person has no account.');
    const maxDays = await getSetting(tx, HR_SETTINGS.representationMaxDays);
    if (endsAt && endsAt.getTime() - startsAt.getTime() > maxDays * 86_400_000)
      throw validation('endsAt', 'too_long', `At most ${maxDays} days`);
    const existing = await tx.representation.findUnique({ where: { id }, select: { principalUserId: true } });
    if (existing) {
      if (existing.principalUserId !== user.id) throw notFound();
      return;
    }
    const today = new Date(`${berlinDate(ctx.now)}T00:00:00Z`);
    const fixed = await tx.fixedSubstitute.findFirst({
      where: {
        unitId,
        principalUserId: user.id,
        ...notWithdrawn,
        validFrom: { lte: today },
        OR: [{ validTo: null }, { validTo: { gt: today } }],
      },
      select: { id: true, substituteUserId: true },
    });
    const substituteUserId = input.substituteUserId ?? fixed?.substituteUserId;
    if (!substituteUserId) throw validation('substituteUserId', 'required', 'A substitute');
    if (substituteUserId === user.id) throw validation('substituteUserId', 'self', 'Someone else.');
    // Decision 5c (F-09): nobody starts a representation with themselves as substitute.
    if (substituteUserId === ctx.principal.userId) throw validation('substituteUserId', 'self_named', 'Someone else names you.');
    // Review 06, F-17 (W4): the person stood in for is an internal, active colleague of the hotel for the
    // period too; an invited account, or one without a role there, would be ended by the job within the hour.
    if (!(await worksIn(tx, user.id, unitId, startsAt > ctx.now ? startsAt : ctx.now, endsAt)))
      throw validation('principalUserId', 'not_in_hotel', 'The person does not work in this hotel for this period.');
    if (!(await worksIn(tx, substituteUserId, unitId, startsAt > ctx.now ? startsAt : ctx.now, endsAt))) {
      throw new AppError('SUBSTITUTE_NOT_IN_HOTEL', 422, 'The substitute does not work in this hotel.');
    }
    // A start within the next minute is "now" (the form sends the moment it was filled in).
    const active = startsAt.getTime() <= ctx.now.getTime() + 60_000;
    await tx.representation.create({
      data: {
        id,
        unitId,
        principalUserId: user.id,
        substituteUserId,
        fixedSubstituteId: fixed && fixed.substituteUserId === substituteUserId ? fixed.id : null,
        startsAt: active && startsAt > ctx.now ? ctx.now : startsAt,
        endsAt,
        status: active ? 'ACTIVE' : 'SCHEDULED',
        activatedAt: active ? ctx.now : null,
        createdById: ctx.principal.userId,
      },
    });
    if (active) await touchRights(tx, substituteUserId);
    await writeAudit(tx, actorOf(ctx, unitId), {
      unitId,
      module: 'admin',
      entityType: 'Representation',
      entityId: id,
      action: 'CREATE',
      changes: [
        { field: 'principal', old: null, new: user.id },
        { field: 'substitute', old: null, new: substituteUserId },
        { field: 'startsAt', old: null, new: startsAt.toISOString() },
        { field: 'endsAt', old: null, new: endsAt?.toISOString() ?? null },
      ],
    });
  }).catch((error: unknown) => {
    if (raisedByDatabase(error, 'representations_one')) throw overlap();
    return sameIdAgain(error, () => withScope(scopeOf(ctx), (tx) => tx.representation.findUnique({ where: { id }, select: { id: true } })));
  });
  return representationOf(ctx, input.employeeId);
}

/**
 * RS-1: closes a representation: ended (it ran) or cancelled (it had not started). This is the one way a
 * representation ends (rule X-21; review 05, F-10): by hand, by the hourly job, and when either person is
 * deactivated or leaves the hotel. The substitute's rights are renewed at once; the person gets a return
 * summary when something was taken over or done (one per representation, F-23); the history names the real
 * end when it came early (F-36).
 */
async function close(tx: Tx, id: string, now: Date, reason: string, actor: Actor) {
  // Review 06, F-10 (W2): the substitute's account first, then the representation row. Deactivating the
  // substitute locks the account and then closes; ending by hand used to lock the row and then the account
  // (its rights version), and the two met in a deadlock. Who stands in never changes, so it is read unlocked.
  const standing = await tx.representation.findUnique({ where: { id }, select: { substituteUserId: true } });
  if (!standing) return null;
  await lockPerson(tx, standing.substituteUserId);
  await tx.$queryRaw`SELECT 1 AS locked FROM representations WHERE id = ${id}::uuid FOR UPDATE`;
  const row = await tx.representation.findUnique({
    where: { id },
    include: { substitute: people, items: { select: { kind: true, summary: true, entityType: true, entityId: true } } },
  });
  if (!row || (row.status !== 'ACTIVE' && row.status !== 'SCHEDULED')) return null;
  const ran = row.status === 'ACTIVE';
  await tx.representation.update({
    where: { id },
    data: { status: ran ? 'ENDED' : 'CANCELLED', endedAt: now, endReason: reason, version: { increment: 1 } },
  });
  if (ran) await touchRights(tx, row.substituteUserId);
  if (ran && row.items.length > 0) {
    await tx.returnSummary.createMany({
      data: [
        {
          id: newId(),
          userId: row.principalUserId,
          periodFrom: row.activatedAt ?? row.startsAt,
          periodTo: now,
          representationIds: [row.id],
          content: {
            substitute: row.substitute.displayName,
            takenOver: row.items
              .filter((item) => item.kind === 'TAKEN_OVER')
              .map((item) => ({ summary: item.summary, type: item.entityType, id: item.entityId })),
            actions: row.items
              .filter((item) => item.kind === 'ACTION')
              .map((item) => ({ summary: item.summary, type: item.entityType, id: item.entityId })),
          },
        },
      ],
      skipDuplicates: true,
    });
  }
  const early = row.endsAt !== null && row.endsAt > now;
  await writeAudit(tx, actor, {
    unitId: row.unitId,
    module: 'admin',
    entityType: 'Representation',
    entityId: id,
    action: 'STATUS_CHANGE',
    changes: [
      { field: 'status', old: row.status, new: ran ? 'ENDED' : 'CANCELLED' },
      ...(early && ran ? [{ field: 'endsAt', old: row.endsAt?.toISOString() ?? null, new: now.toISOString() }] : []),
    ],
    reason,
  });
  return row;
}

/** RE-2: ends a representation early by hand (or cancels one that has not started). */
export async function endRepresentation(ctx: AuthContext, id: string, input: { version: number }): Promise<void> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id)) throw notFound();
  await withScope(scopeOf(ctx), async (tx) => {
    const seen = await tx.representation.findUnique({ where: { id }, select: { unitId: true, substituteUserId: true } });
    if (!seen) throw notFound();
    await authorize(tx, ctx, MANAGE, { unitId: seen.unitId, access: 'write' });
    // Review 07, F-10: the version is compared under the locks (`close`'s order), so an "Extend" saved
    // meanwhile makes this end answer "changed meanwhile" instead of undoing it.
    await lockPerson(tx, seen.substituteUserId);
    await tx.$queryRaw`SELECT 1 AS locked FROM representations WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.representation.findUniqueOrThrow({ where: { id }, select: { version: true, status: true } });
    if (row.version !== input.version) throw versionConflict();
    if (row.status !== 'ACTIVE' && row.status !== 'SCHEDULED') throw invalidState('This representation is over.');
    await close(tx, id, ctx.now, 'ended by hand', actorOf(ctx, seen.unitId));
  });
}

/**
 * Review 06, F-15 (decision 9): a representation that runs, or is planned, gets a later end, with the right
 * that starts one. The whole period from its start stays within `representation.maxDays`; both people still
 * work in the hotel until the new end. The same order of locks as `close`.
 */
export async function extendRepresentation(ctx: AuthContext, id: string, input: { version: number; endsAt: string }): Promise<void> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id)) throw notFound();
  const endsAt = new Date(input.endsAt);
  if (Number.isNaN(endsAt.getTime())) throw validation('endsAt', 'invalid', 'A time');
  await withScope(scopeOf(ctx), async (tx) => {
    const seen = await tx.representation.findUnique({ where: { id }, select: { unitId: true, substituteUserId: true } });
    if (!seen) throw notFound();
    await authorize(tx, ctx, MANAGE, { unitId: seen.unitId, access: 'write' });
    await lockPerson(tx, seen.substituteUserId);
    await tx.$queryRaw`SELECT 1 AS locked FROM representations WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.representation.findUniqueOrThrow({
      where: { id },
      select: { unitId: true, version: true, status: true, startsAt: true, endsAt: true, principalUserId: true, substituteUserId: true },
    });
    if (row.version !== input.version) throw versionConflict();
    if (row.status !== 'ACTIVE' && row.status !== 'SCHEDULED') throw invalidState('This representation is over.');
    if (row.endsAt && endsAt <= row.endsAt) throw validation('endsAt', 'before_current', 'After the current end.');
    const maxDays = await getSetting(tx, HR_SETTINGS.representationMaxDays);
    if (endsAt.getTime() - row.startsAt.getTime() > maxDays * 86_400_000)
      throw validation('endsAt', 'too_long', `At most ${maxDays} days from the start`);
    const from = row.startsAt > ctx.now ? row.startsAt : ctx.now;
    if (!(await worksIn(tx, row.principalUserId, row.unitId, from, endsAt)))
      throw validation('principalUserId', 'not_in_hotel', 'The person does not work in this hotel until then.');
    if (!(await worksIn(tx, row.substituteUserId, row.unitId, from, endsAt)))
      throw new AppError('SUBSTITUTE_NOT_IN_HOTEL', 422, 'The substitute does not work in this hotel until then.');
    await tx.representation.update({ where: { id }, data: { endsAt, version: { increment: 1 } } });
    await writeAudit(tx, actorOf(ctx, row.unitId), {
      unitId: row.unitId,
      module: 'hr',
      entityType: 'Representation',
      entityId: id,
      action: 'UPDATE',
      changes: [{ field: 'endsAt', old: row.endsAt?.toISOString() ?? null, new: endsAt.toISOString() }],
    });
  });
}

/** Does the account still stand in, or stand for, someone in this hotel now? Internal, active, working there. */
const stillThere = async (tx: Tx, userId: string, unitId: string, now: Date) => worksIn(tx, userId, unitId, now);

/**
 * Review 08, F-21 (decision 10): a person and everyone they stand in for or who stands in for them (running or planned
 * representations), their accounts locked before anything of theirs is written. Two such people deactivated at the
 * same moment then take each other's accounts in one order (closing a representation locks the substitute's account;
 * without this, one deactivation held its own account while waiting for the other's). Review 09, F-09 (decision 7):
 * lowest id first, the order `AGENT.md` §4 and `platform/locks.ts` declare for two people; review 08 had chosen
 * highest first, which met the rights page (the principal, then the substitute) in a deadlock.
 */
export async function lockPersonAndSubstitutes(tx: Tx, userId: string): Promise<void> {
  const rows = await tx.representation.findMany({
    where: { status: { in: ['ACTIVE', 'SCHEDULED'] }, OR: [{ principalUserId: userId }, { substituteUserId: userId }] },
    select: { principalUserId: true, substituteUserId: true },
  });
  const ids = [...new Set([userId, ...rows.flatMap((row) => [row.principalUserId, row.substituteUserId])])].sort();
  for (const id of ids) await lockPerson(tx, id);
}

/**
 * Decision 5e (review 05, F-10): when a person or a substitute is deactivated, or loses their last role in
 * a hotel, by any way (offboarding, the Users page, ending a role, the hourly job), every representation
 * between them and someone there ends through `close`, and their fixed-substitute entries there end today
 * (or are withdrawn when they had not started). Tasks a substitute who is gone took over go back to the
 * person they took them from, when that person is still there; else they stay and the summary names them.
 * Call it in the transaction that made the change, after the change.
 */
export async function endRepresentationsWhereGone(tx: Tx, userId: string, now: Date, actor: Actor): Promise<number> {
  const running = await tx.representation.findMany({
    where: { status: { in: ['ACTIVE', 'SCHEDULED'] }, OR: [{ principalUserId: userId }, { substituteUserId: userId }] },
    select: { id: true, unitId: true, principalUserId: true, substituteUserId: true },
    // Review 07, F-16: by substitute, so two of these at once lock the substitutes in one order (`close` locks
    // the substitute first); a representation id alone gave two people's substitutes opposite orders.
    orderBy: [{ substituteUserId: 'asc' }, { id: 'asc' }],
  });
  let ended = 0;
  for (const row of running) {
    const principalThere = await stillThere(tx, row.principalUserId, row.unitId, now);
    const substituteThere = await stillThere(tx, row.substituteUserId, row.unitId, now);
    if (principalThere && substituteThere) continue;
    const closed = await close(tx, row.id, now, 'left or deactivated', actor);
    if (!closed) continue;
    ended += 1;
    if (!substituteThere && principalThere)
      await giveBackTasks(tx, row.id, row.unitId, row.substituteUserId, row.principalUserId, now, actor);
  }
  const today = new Date(`${berlinDate(now)}T00:00:00Z`);
  const entries = await tx.fixedSubstitute.findMany({
    where: {
      ...notWithdrawn,
      OR: [{ principalUserId: userId }, { substituteUserId: userId }],
      AND: [{ OR: [{ validTo: null }, { validTo: { gt: today } }] }],
    },
    select: { id: true, unitId: true, principalUserId: true, substituteUserId: true, validFrom: true, validTo: true },
  });
  for (const entry of entries) {
    if (
      (await stillThere(tx, entry.principalUserId, entry.unitId, now)) &&
      (await stillThere(tx, entry.substituteUserId, entry.unitId, now))
    )
      continue;
    const started = entry.validFrom < today;
    await tx.fixedSubstitute.update({
      where: { id: entry.id },
      data: started
        ? { validTo: today, version: { increment: 1 } }
        : { withdrawnAt: now, withdrawnById: actor.type === 'SYSTEM' ? null : actor.userId, version: { increment: 1 } },
    });
    await writeAudit(tx, actor, {
      unitId: entry.unitId,
      module: 'admin',
      entityType: 'FixedSubstitute',
      entityId: entry.id,
      action: started ? 'UPDATE' : 'STATUS_CHANGE',
      changes: started
        ? [{ field: 'validTo', old: entry.validTo ? dayOf(entry.validTo) : null, new: dayOf(today) }]
        : [{ field: 'status', old: 'SET', new: 'WITHDRAWN' }],
      reason: 'left or deactivated',
    });
  }
  return ended;
}

/** F-10: open tasks a substitute who is gone took over in this representation go back to the person. */
async function giveBackTasks(tx: Tx, representationId: string, unitId: string, from: string, to: string, now: Date, actor: Actor) {
  const items = await tx.representationItem.findMany({
    where: { representationId, kind: 'TAKEN_OVER', entityType: 'Task' },
    select: { entityId: true },
  });
  const { planTaskReminders } = await import('../tasks/task-reminders');
  for (const item of items) {
    await tx.$queryRaw`SELECT 1 AS locked FROM tasks WHERE id = ${item.entityId}::uuid FOR UPDATE`;
    const task = await tx.task.findUnique({
      where: { id: item.entityId },
      select: {
        id: true,
        unitId: true,
        assigneeUserId: true,
        reviewerUserId: true,
        status: true,
        dueAt: true,
        allDay: true,
        compliance: true,
      },
    });
    if (!task || task.unitId !== unitId || task.assigneeUserId !== from || !['OPEN', 'IN_PROGRESS'].includes(task.status)) continue;
    if (task.reviewerUserId === to) continue;
    await tx.task.update({ where: { id: task.id }, data: { assigneeUserId: to, status: 'OPEN', version: { increment: 1 } } });
    await planTaskReminders(
      tx,
      { id: task.id, unitId, assigneeUserId: to, dueAt: task.dueAt, allDay: task.allDay, compliance: task.compliance },
      now,
    );
    await writeAudit(tx, actor, {
      unitId,
      module: 'tasks',
      entityType: 'Task',
      entityId: task.id,
      action: 'UPDATE',
      changes: [{ field: 'assignee', old: from, new: to }],
      reason: 'Vertretung beendet: zurück an die vertretene Person',
    });
  }
}

// ── The substitute's side (RE-4) ─────────────────────────────────────────────

export interface MyRepresentation {
  id: string;
  unitId: string;
  principal: PersonRef;
  endsAt: string | null;
  tasks: Array<{ id: string; number: string; title: string; dueAt: string | null }>;
}

/** The representations the reader runs now, with the person's open tasks to take over (RE-4). */
export async function myRepresentations(ctx: AuthContext): Promise<MyRepresentation[]> {
  return withScope(scopeOf(ctx), async (tx) => {
    const rows = await tx.representation.findMany({
      where: {
        substituteUserId: ctx.principal.userId,
        status: 'ACTIVE',
        startsAt: { lte: ctx.now },
        OR: [{ endsAt: null }, { endsAt: { gt: ctx.now } }],
      },
      include: { principal: people, fixedSubstitute: { select: { coversTasksAndApprovals: true } } },
      orderBy: { startsAt: 'asc' },
    });
    const result: MyRepresentation[] = [];
    for (const row of rows) {
      const covers = row.fixedSubstitute?.coversTasksAndApprovals ?? true;
      const tasks = covers
        ? await tx.task.findMany({
            where: { assigneeUserId: row.principalUserId, unitId: row.unitId, status: { in: ['OPEN', 'IN_PROGRESS'] } },
            orderBy: [{ dueAt: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
            take: 50,
            select: { id: true, number: true, title: true, dueAt: true },
          })
        : [];
      result.push({
        id: row.id,
        unitId: row.unitId,
        principal: nameOf(row.principal),
        endsAt: row.endsAt?.toISOString() ?? null,
        tasks: tasks.map((task) => ({ id: task.id, number: task.number, title: task.title, dueAt: task.dueAt?.toISOString() ?? null })),
      });
    }
    return result;
  });
}

/** RE-4: the substitute takes over one of the person's open tasks; it stays with them after the return (AUTH-20). */
export async function takeOverTask(ctx: AuthContext, representationId: string, taskId: string): Promise<void> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(representationId) || !isUuid(taskId)) throw notFound();
  await withScope(scopeOf(ctx), async (tx) => {
    // Review 06, F-17: the representation is read under a share lock, so its end (`close`, which takes the
    // row for update) waits for this take-over and names it in the summary, or this one sees it ended.
    // Review 08, F-21: the representation before the task, the order of a closing that hands tasks back.
    await tx.$queryRaw`SELECT 1 AS locked FROM representations WHERE id = ${representationId}::uuid FOR SHARE`;
    await tx.$queryRaw`SELECT 1 AS locked FROM tasks WHERE id = ${taskId}::uuid FOR UPDATE`;
    const representation = await tx.representation.findUnique({
      where: { id: representationId },
      include: { fixedSubstitute: { select: { coversTasksAndApprovals: true } }, principal: people },
    });
    const running =
      representation &&
      representation.substituteUserId === ctx.principal.userId &&
      representation.status === 'ACTIVE' &&
      (representation.endsAt === null || representation.endsAt > ctx.now) &&
      (representation.fixedSubstitute?.coversTasksAndApprovals ?? true);
    if (!running) throw notFound();
    const task = await tx.task.findUnique({
      where: { id: taskId },
      select: {
        assigneeUserId: true,
        reviewerUserId: true,
        unitId: true,
        status: true,
        title: true,
        number: true,
        dueAt: true,
        allDay: true,
        compliance: true,
      },
    });
    if (!task || task.unitId !== representation.unitId) throw notFound();
    if (task.assigneeUserId !== representation.principalUserId || (task.status !== 'OPEN' && task.status !== 'IN_PROGRESS')) {
      throw invalidState('This task is no longer the person’s open task.');
    }
    // F-11: taking over runs the task's own rule for a new responsible person (K-4).
    if (task.reviewerUserId === ctx.principal.userId) throw invalidState('You review this task; someone else must do it.');
    await tx.task.update({ where: { id: taskId }, data: { assigneeUserId: ctx.principal.userId, version: { increment: 1 } } });
    // F-11: the reminders move to the new responsible person.
    const { planTaskReminders } = await import('../tasks/task-reminders');
    await planTaskReminders(
      tx,
      {
        id: taskId,
        unitId: task.unitId,
        assigneeUserId: ctx.principal.userId,
        dueAt: task.dueAt,
        allDay: task.allDay,
        compliance: task.compliance,
      },
      ctx.now,
    );
    await tx.representationItem.create({
      data: {
        id: newId(),
        unitId: representation.unitId,
        representationId,
        entityType: 'Task',
        entityId: taskId,
        kind: 'TAKEN_OVER',
        summary: `${task.number} · ${task.title}`,
      },
    });
    await writeAudit(
      tx,
      { ...actorOf(ctx, representation.unitId), actingForUserId: representation.principalUserId },
      {
        unitId: representation.unitId,
        module: 'tasks',
        entityType: 'Task',
        entityId: taskId,
        action: 'UPDATE',
        changes: [{ field: 'assignee', old: representation.principalUserId, new: ctx.principal.userId }],
        reason: `In Vertretung für ${representation.principal.displayName} übernommen`,
      },
    );
  });
}

/**
 * F-36: the links on the substitute's Home and in the return summary open the task. A task is readable
 * through a representation when the reader stands in, now, for the person responsible for it (and the
 * representation covers tasks), or when it was taken over in one of the reader's own representations.
 * The tasks module asks this after its own rule said no; it answers only yes or no.
 */
export async function readsTaskThroughRepresentation(tx: Tx, userId: string, taskId: string, now: Date): Promise<boolean> {
  const task = await tx.task.findUnique({ where: { id: taskId }, select: { unitId: true, assigneeUserId: true } });
  if (!task) return false;
  if (task.assigneeUserId) {
    const running = await tx.representation.findFirst({
      where: {
        substituteUserId: userId,
        principalUserId: task.assigneeUserId,
        unitId: task.unitId,
        status: 'ACTIVE',
        startsAt: { lte: now },
        OR: [{ endsAt: null }, { endsAt: { gt: now } }],
        AND: [{ OR: [{ fixedSubstituteId: null }, { fixedSubstitute: { coversTasksAndApprovals: true } }] }],
      },
      select: { id: true },
    });
    if (running) return true;
  }
  const item = await tx.representationItem.findFirst({
    where: { entityType: 'Task', entityId: taskId, representation: { principalUserId: userId } },
    select: { id: true },
  });
  return item !== null;
}

// ── The person's return (RS-2) ───────────────────────────────────────────────

export interface ReturnSummaryView {
  id: string;
  periodFrom: string;
  periodTo: string;
  substitute: string;
  takenOver: Array<{ summary: string; type: string; id: string }>;
  actions: Array<{ summary: string; type: string; id: string }>;
}

/** COM-33: the oldest summary the person has not confirmed; the first showing is noted. */
export async function myReturnSummary(ctx: AuthContext): Promise<ReturnSummaryView | null> {
  if (ctx.viewAs) return null;
  return withScope(scopeOf(ctx), async (tx) => {
    const row = await tx.returnSummary.findFirst({
      where: { userId: ctx.principal.userId, status: 'PENDING' },
      orderBy: { periodTo: 'asc' },
    });
    if (!row) return null;
    if (!row.firstShownAt) await tx.returnSummary.update({ where: { id: row.id }, data: { firstShownAt: ctx.now } });
    const content = row.content as {
      substitute?: string;
      takenOver?: ReturnSummaryView['takenOver'];
      actions?: ReturnSummaryView['actions'];
    };
    return {
      id: row.id,
      periodFrom: row.periodFrom.toISOString(),
      periodTo: row.periodTo.toISOString(),
      substitute: content.substitute ?? '',
      takenOver: content.takenOver ?? [],
      actions: content.actions ?? [],
    };
  });
}

/** F-36: does a return summary wait for the reader? The page guard sends them to it before other pages. */
export async function hasPendingReturnSummary(ctx: AuthContext): Promise<boolean> {
  if (ctx.viewAs) return false;
  return withScope(scopeOf(ctx), async (tx) =>
    Boolean(await tx.returnSummary.findFirst({ where: { userId: ctx.principal.userId, status: 'PENDING' }, select: { id: true } })),
  );
}

/** RS-2: "Confirm". */
export async function acknowledgeReturnSummary(ctx: AuthContext, id: string): Promise<void> {
  if (ctx.viewAs) throw readOnly();
  if (!isUuid(id)) throw notFound();
  await withScope(scopeOf(ctx), async (tx) => {
    const changed = await tx.returnSummary.updateMany({
      where: { id, userId: ctx.principal.userId, status: 'PENDING' },
      data: { status: 'ACKNOWLEDGED', acknowledgedAt: ctx.now },
    });
    if (changed.count === 0 && !(await tx.returnSummary.findFirst({ where: { id, userId: ctx.principal.userId }, select: { id: true } })))
      throw notFound();
  });
}

// ── The hourly job (part 3b) ────────────────────────────────────────────────

export interface RepresentationTick {
  started: number;
  ended: number;
  reminded: number;
  /** F-21: rows that failed; kept as errors, the others go on. */
  representationsFailed: number;
}

/**
 * RE-2, RS-1, RS-2: representations start and end at their times; a summary not confirmed is reminded once.
 * Review 05, F-10 and F-21: a running one whose person or substitute is no longer there ends too; each row
 * in its own transaction, read again under its lock, and one that fails does not stop the others.
 */
export async function runRepresentationTick(now: Date = new Date()): Promise<RepresentationTick> {
  const result: RepresentationTick = { started: 0, ended: 0, reminded: 0, representationsFailed: 0 };
  const due = await withScope(systemScope('hr: tick, representations'), (tx) =>
    tx.representation.findMany({
      where: {
        OR: [{ status: 'SCHEDULED', startsAt: { lte: now } }, { status: 'ACTIVE', endsAt: { lte: now } }, { status: 'ACTIVE' }],
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    }),
  );
  for (const { id } of due) {
    try {
      await withScope(systemScope('hr: tick, representations'), async (tx) => {
        // Review 07, F-04: the order of the lock table, as `close`, "End" and "Extend": the substitute's account
        // first (who stands in never changes, so it is read unlocked), then the representation row.
        const standing = await tx.representation.findUnique({ where: { id }, select: { substituteUserId: true } });
        if (!standing) return;
        await lockPerson(tx, standing.substituteUserId);
        await tx.$queryRaw`SELECT 1 AS locked FROM representations WHERE id = ${id}::uuid FOR UPDATE`;
        const row = await tx.representation.findUnique({
          where: { id },
          select: { status: true, startsAt: true, endsAt: true, substituteUserId: true, principalUserId: true, unitId: true },
        });
        if (!row) return;
        const over = row.endsAt !== null && row.endsAt <= now;
        if (row.status === 'SCHEDULED' && row.startsAt <= now && !over) {
          if (
            !(await stillThere(tx, row.substituteUserId, row.unitId, now)) ||
            !(await stillThere(tx, row.principalUserId, row.unitId, now))
          ) {
            if (await close(tx, id, now, 'left or deactivated', SYSTEM_ACTOR)) result.ended += 1;
            return;
          }
          await tx.representation.update({ where: { id }, data: { status: 'ACTIVE', activatedAt: now, version: { increment: 1 } } });
          await touchRights(tx, row.substituteUserId);
          await writeAudit(tx, SYSTEM_ACTOR, {
            unitId: row.unitId,
            module: 'admin',
            entityType: 'Representation',
            entityId: id,
            action: 'STATUS_CHANGE',
            changes: [{ field: 'status', old: 'SCHEDULED', new: 'ACTIVE' }],
          });
          result.started += 1;
          return;
        }
        if ((row.status === 'ACTIVE' || row.status === 'SCHEDULED') && over) {
          if (await close(tx, id, now, 'period over', SYSTEM_ACTOR)) result.ended += 1;
          return;
        }
        if (row.status === 'ACTIVE') {
          const principalThere = await stillThere(tx, row.principalUserId, row.unitId, now);
          const substituteThere = await stillThere(tx, row.substituteUserId, row.unitId, now);
          if (principalThere && substituteThere) return;
          if (await close(tx, id, now, 'left or deactivated', SYSTEM_ACTOR)) {
            result.ended += 1;
            if (!substituteThere && principalThere)
              await giveBackTasks(tx, id, row.unitId, row.substituteUserId, row.principalUserId, now, SYSTEM_ACTOR);
          }
        }
      });
    } catch (error) {
      result.representationsFailed += 1;
      logger.error({ representationId: id, err: error }, 'hr.tick: a representation failed');
      await captureError({ source: 'JOB', route: 'hr.tick', error, unitId: null });
    }
  }
  // RS-2: one reminder after `returnSummary.remindAfterHours` from the first showing.
  await withScope(systemScope('hr: tick, return summaries'), async (tx) => {
    const hours = await getSetting(tx, HR_SETTINGS.returnSummaryRemindAfterHours);
    const waiting = await tx.returnSummary.findMany({
      where: { status: 'PENDING', remindedAt: null, firstShownAt: { lte: new Date(now.getTime() - hours * 3_600_000) } },
      select: { id: true, userId: true },
    });
    for (const summary of waiting) {
      await tx.returnSummary.update({ where: { id: summary.id }, data: { remindedAt: now } });
      if (
        await notifyOnce(tx, {
          event: 'platform.return-summary.reminder',
          recordType: 'ReturnSummary',
          recordId: summary.id,
          unitId: null,
          recipients: { users: [summary.userId] },
          actorUserId: null,
          params: {},
          dedupeKey: `platform.return-summary.reminder:${summary.id}`,
        })
      )
        result.reminded += 1;
    }
  });
  return result;
}
