// Review 09, probes of file A (docs/reviews/2026-12-16-review-09-review-08-fixes.md, appendix; the review's
// `zzr9-a.test.ts`): the roster's confirmations. P9-AL (a leaver's open confirmation), P9-ST (a change after the shift
// has started), P9-DC (one confirmation, three departments).
// Each probe states the correct behaviour and is marked as an expected failure until its fix (review 09 decision 11);
// each checks a control first ("control ..."), so a failed set-up is not mistaken for the defect, and prints one
// observation line (PROBE_LOG=1).
// Hotels ZZA (P9-AL), ZZB (P9-ST), ZZC (P9-DC).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  acknowledgeShiftChange,
  AppError,
  buildAuthContext,
  clearGrantCache,
  createDepartment,
  createEmployee,
  departmentOverview,
  disconnectDb,
  getEmployee,
  linkAccount,
  myOpenShiftChanges,
  newId,
  publicationPreview,
  publishWeeks,
  removeShift,
  rosterAcknowledgments,
  rosterWeek,
  saveShift,
  setDepartmentHead,
  setExitDate,
  setUnitDepartment,
  type AuthContext,
  type ShiftInput,
} from '../src';
import { berlinDayTime } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { deliverNotifications } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, moduleLive, system } from './helpers';

const out = (line: string) => {
  if (process.env.PROBE_LOG) process.stderr.write(`[probe] ${line}\n`);
};
const as = (userId: string) => buildAuthContext(userId);
const at = async (userId: string, now: Date): Promise<AuthContext> => ({ ...(await as(userId)), now });
const code = (error: unknown) => {
  if (error instanceof AppError) {
    const details = error.details?.map((d) => `${d.field}.${d.code}`).join(',');
    return details ? `${error.code}:${details}` : error.code;
  }
  const e = error as { name?: string; code?: string; message?: string };
  const db = e.message?.match(/Code: `(\w+)`. Message: `([^`]*)`/);
  return `non-app-error: ${e.name} ${e.code ?? ''} ${db ? `${db[1]} ${db[2]}` : (e.message ?? String(error)).replace(/\s+/g, ' ').slice(0, 200)}`;
};
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const tag = Date.now().toString(36).slice(-5);
const day = dayFromToday;
const plus = (d: string, days: number) => new Date(Date.parse(`${d}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** A Monday some weeks ahead, its own for each use. */
let weeksAhead = 3;
const nextMonday = () => {
  weeksAhead += 1;
  const d = new Date(`${day(7 * weeksAhead)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};

type Hotel = { unitId: string; director: string; deps: string[] };
let superAdmin: string;
let functionId: string;
let hotelAL: Hotel; // ZZA
let hotelST: Hotel; // ZZB
let hotelDC: Hotel; // ZZC
let counter = 0;
let depCounter = 0;
const sa = () => as(superAdmin);

async function makeHotel(code: string, departments: number): Promise<Hotel> {
  const unitId = await createUnit(code);
  const director = await createUser();
  await assignRole(director, 'LA', unitId);
  clearGrantCache();
  await moduleLive(unitId, ['roster', 'time'], superAdmin);
  const deps: string[] = [];
  for (let i = 0; i < departments; i += 1) {
    depCounter += 1;
    const made = await createDepartment(await sa(), newId(), {
      code: `Z9${depCounter}${tag}`.toUpperCase().slice(0, 10),
      name: `Abteilung Z9 ${depCounter} ${tag}`,
    });
    const row = await setUnitDepartment(await sa(), unitId, made.id, true);
    if (!row.inUnit?.unitDepartmentId) throw new Error('setup: department not switched on');
    deps.push(row.inUnit.unitDepartmentId);
  }
  return { unitId, director, deps };
}

/** An employee of the hotel with an account (EMP there), in the department given (the hotel's first by default). */
async function staff(hotel: Hotel, dep = hotel.deps[0] as string) {
  counter += 1;
  const account = await createUser();
  await assignRole(account, 'EMP', hotel.unitId);
  const employee = await createEmployee(await sa(), newId(), {
    employeeNumber: `ZR9A-${tag}-${counter}`,
    firstName: 'Probe',
    lastName: `Neun A ${counter}`,
    email: `zr9a-${newId()}@example.test`,
    phone: '+49 331 555 9901',
    entryDate: day(-100),
    unitId: hotel.unitId,
    unitDepartmentId: dep,
    functionValueId: functionId,
  });
  await linkAccount(await sa(), employee.id, { version: employee.version, userId: account });
  clearGrantCache();
  return { account, employeeId: employee.id };
}
const version = async (employeeId: string) => (await getEmployee(await sa(), employeeId)).version;
const shiftIn = (hotel: Hotel, employeeId: string, shiftDate: string, overrides: Partial<ShiftInput> = {}): ShiftInput => ({
  unitId: hotel.unitId,
  employeeId,
  shiftDate,
  startTime: '06:30',
  endTime: '14:30',
  endsNextDay: false,
  ...overrides,
});
const weekOf = (hotel: Hotel, monday: string) =>
  system((tx) =>
    tx.rosterWeek.findUniqueOrThrow({ where: { unitId_weekStart: { unitId: hotel.unitId, weekStart: new Date(`${monday}T00:00:00Z`) } } }),
  );
async function publishAs(ctx: AuthContext, hotel: Hotel, monday: string) {
  const week = await weekOf(hotel, monday);
  return publishWeeks(ctx, newId(), { unitId: hotel.unitId, weeks: [{ weekId: week.id, version: week.version }] });
}
/** The person's changes still waiting for confirmation (not confirmed, not replaced). */
const openChanges = (employeeId: string) =>
  system((tx) =>
    tx.shiftChange.findMany({
      where: { employeeId, requiresAcknowledgment: true, acknowledgedAt: null, supersededById: null },
      orderBy: { createdAt: 'asc' },
    }),
  );
const clockOf = (d: Date | null | undefined) =>
  d ? new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', dateStyle: 'short', timeStyle: 'short' }).format(d) : 'none';

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  clearGrantCache();
  hotelAL = await makeHotel('ZZA', 1);
  hotelST = await makeHotel('ZZB', 1);
  hotelDC = await makeHotel('ZZC', 2);
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

// ── P9-AL ────────────────────────────────────────────────────────────────

describe("P9-AL a leaver's open confirmation still asks the person, and confirming it late alerts the planners", () => {
  // KNOWN-ISSUE: review 09, F-01 (P9-AL)
  it.fails(
    'P9-AL p and c each with an open change on M+3; p gets the exit date M+2; lists, counts and a late confirmation',
    async () => {
      const H = hotelAL;
      const dep = H.deps[0] as string;
      const p = await staff(H);
      const c = await staff(H);
      const head = await staff(H);
      await setDepartmentHead(await sa(), newId(), { unitDepartmentId: dep, employeeId: head.employeeId, effectiveFrom: day(0) });
      clearGrantCache();
      const m = nextMonday();
      const sp = await saveShift(await sa(), newId(), shiftIn(H, p.employeeId, plus(m, 3)));
      const sc = await saveShift(await sa(), newId(), shiftIn(H, c.employeeId, plus(m, 3)));
      await publishAs(await sa(), H, m);
      for (const [s, who] of [
        [sp, p],
        [sc, c],
      ] as const)
        await saveShift(await sa(), s.shift.id, {
          ...shiftIn(H, who.employeeId, plus(m, 3), { startTime: '10:00', endTime: '18:00' }),
          version: s.shift.version,
        });
      await publishAs(await sa(), H, m);
      const [cp] = await openChanges(p.employeeId);
      const [cc] = await openChanges(c.employeeId);
      if (!cp || !cc || !cp.deadlineAt || !cc.deadlineAt) throw new Error('setup: no open change');
      const exit = await answer(setExitDate(await sa(), p.employeeId, { version: await version(p.employeeId), exitDate: plus(m, 2) }));
      clearGrantCache();
      // Precondition: ADM-06 shows p's change as LEFT.
      const adm = await rosterAcknowledgments(await sa(), H.unitId, m);
      const pState = adm.rows.find((r) => r.id === cp.id)?.state;
      const cState = adm.rows.find((r) => r.id === cc.id)?.state;
      // Home's open actions.
      const pList = (await myOpenShiftChanges(await as(p.account))).map((r) => r.id);
      const cList = (await myOpenShiftChanges(await as(c.account))).map((r) => r.id);
      // The week view's count against ADM-06's; DH-01 as a head of p's department.
      const week = await rosterWeek(await sa(), H.unitId, m);
      const weekPeople = week.people.map((r) => r.employeeId);
      const dh = await departmentOverview(await as(head.account), H.unitId);
      const dhOpen = dh.departments.find((d) => d.id === dep)?.openConfirmations;
      // Confirming a minute after the deadline (Thursday 06:30, the earlier start), then the messages.
      const lateC = await answer(acknowledgeShiftChange(await at(c.account, new Date(cc.deadlineAt.getTime() + 60_000)), cc.id));
      const lateP = await answer(acknowledgeShiftChange(await at(p.account, new Date(cp.deadlineAt.getTime() + 60_000)), cp.id));
      await deliverNotifications();
      const alerts = (id: string) => system((tx) => tx.notification.count({ where: { entityId: id, eventTypeKey: 'roster.ack.late' } }));
      const pAlerts = await alerts(cp.id);
      const cAlerts = await alerts(cc.id);
      const pAfter = await system((tx) =>
        tx.shiftChange.findUniqueOrThrow({ where: { id: cp.id }, select: { acknowledgedAt: true, acknowledgedAfterDeadline: true } }),
      );
      const obs = `setExitDate(p, M+2)=${exit} | ADM-06: p's row=${pState} c's row=${cState} counts=${JSON.stringify(adm.counts)} | myOpenShiftChanges: p's list has p's change=${pList.includes(cp.id)} (${pList.length} items) control c's list has c's change=${cList.includes(cc.id)} | rosterWeek(sa).openConfirmations=${week.openConfirmations} vs ADM-06 counts.open=${adm.counts.open} (p among the week's people=${weekPeople.includes(p.employeeId)}) | DH-01 (head of p's department) openConfirmations=${dhOpen} (expected 1: c only) | deadline p=${clockOf(cp.deadlineAt)} c=${clockOf(cc.deadlineAt)} | control: c confirms at deadline+1 min=${lateC} roster.ack.late about c=${cAlerts} | p confirms at deadline+1 min=${lateP} (confirmed late=${pAfter.acknowledgedAfterDeadline}) roster.ack.late about p=${pAlerts}`;
      out(`P9-AL ${obs}`);
      expect(
        exit === 'ok' && pState === 'LEFT' && cState === 'OPEN' && cList.includes(cc.id) && lateC === 'ok' && cAlerts >= 1,
        `control ${obs}`,
      ).toBe(true);
      expect(
        {
          pListed: pList.includes(cp.id),
          lateAlertAboutP: lateP !== 'ok' || pAlerts === 0 ? 'refused or none' : `${lateP}, ${pAlerts} alerts`,
          weekCountMatchesAdm06: week.openConfirmations === adm.counts.open,
          dh01CountsC: dhOpen,
        },
        `P9-AL ${obs}`,
      ).toEqual({ pListed: false, lateAlertAboutP: 'refused or none', weekCountMatchesAdm06: true, dh01CountsC: 1 });
    },
    90_000,
  );
});

// ── P9-ST ────────────────────────────────────────────────────────────────

describe('P9-ST a change after a shift has started leaves the earlier confirmation open', () => {
  /** p's shift on D = M+2 14:00-20:00 published at T0 (Tuesday 12:00), then its start moved to 13:00 and published (C2 open). */
  async function startedSetUp() {
    const H = hotelST;
    const p = await staff(H);
    const m = nextMonday();
    const D = plus(m, 2);
    const t0 = berlinDayTime(plus(m, 1), '12:00');
    const t1 = berlinDayTime(D, '13:30');
    const s1 = await saveShift(await at(superAdmin, t0), newId(), shiftIn(H, p.employeeId, D, { startTime: '14:00', endTime: '20:00' }));
    await publishAs(await at(superAdmin, t0), H, m);
    const s2 = await saveShift(await at(superAdmin, t0), s1.shift.id, {
      ...shiftIn(H, p.employeeId, D, { startTime: '13:00', endTime: '20:00' }),
      version: s1.shift.version,
    });
    await publishAs(await at(superAdmin, t0), H, m);
    const [c2] = await openChanges(p.employeeId);
    if (!c2) throw new Error('setup: C2 not open');
    await deliverNotifications();
    return { H, p, m, D, t0, t1, key: s1.shift.id, s2, c2 };
  }
  const v3Changes = async (H: Hotel, m: string) => {
    const week = await weekOf(H, m);
    return system((tx) =>
      tx.shiftChange.findMany({
        where: { rosterWeekId: week.id, rosterVersion: { versionNo: 3 } },
        select: { id: true, kind: true, changedFields: true, requiresAcknowledgment: true },
      }),
    );
  };
  const toldOpen = (account: string, ids: string[]) =>
    system((tx) =>
      tx.notification.count({ where: { recipientUserId: account, eventTypeKey: 'roster.shift.changed-info-open', entityId: { in: ids } } }),
    );
  const c2Now = (id: string) =>
    system((tx) =>
      tx.shiftChange.findUniqueOrThrow({ where: { id }, select: { supersededById: true, acknowledgedAt: true, deadlineAt: true } }),
    );

  // KNOWN-ISSUE: review 09, F-03 (P9-ST)

  it.fails(
    'P9-ST (a) at D 13:30 the start moves to 09:00 and is published; (b) at D 13:30 the shift is removed and published; control: a note at T0',
    async () => {
      // Control: at T0, v3 changes only the internal note: C2 stays open and the person is told it still waits (F-04).
      const k = await startedSetUp();
      await saveShift(await at(superAdmin, k.t0), k.key, {
        ...shiftIn(k.H, k.p.employeeId, k.D, { startTime: '13:00', endTime: '20:00', internalNote: 'Schlüssel' }),
        version: k.s2.shift.version,
      });
      const kPublish = await answer(publishAs(await at(superAdmin, k.t0), k.H, k.m));
      await deliverNotifications();
      const kV3 = await v3Changes(k.H, k.m);
      const kC2 = await c2Now(k.c2.id);
      const kTold = await toldOpen(
        k.p.account,
        kV3.map((r) => r.id),
      );

      // (a) After the start (13:00, and the new start 09:00): the start moves to 09:00.
      const a = await startedSetUp();
      const aSave = await answer(
        saveShift(await at(superAdmin, a.t1), a.key, {
          ...shiftIn(a.H, a.p.employeeId, a.D, { startTime: '09:00', endTime: '20:00' }),
          version: a.s2.shift.version,
        }),
      );
      const preview = await publicationPreview(await at(superAdmin, a.t1), a.H.unitId, [a.m]);
      const aReplaces = preview.weeks[0]?.replaces;
      const aLines = preview.weeks[0]?.changes.map((c) => `${c.kind}[${c.fields.join('+')}] needsConfirmation=${c.needsConfirmation}`);
      const aPublish = await answer(publishAs(await at(superAdmin, a.t1), a.H, a.m));
      await deliverNotifications();
      const aV3 = await v3Changes(a.H, a.m);
      const aReplaced = await system((tx) => tx.shiftChange.count({ where: { supersededById: { in: aV3.map((r) => r.id) } } }));
      const aC2 = await c2Now(a.c2.id);
      const aTold = await toldOpen(
        a.p.account,
        aV3.map((r) => r.id),
      );

      // (b) After the start: the shift is removed.
      const b = await startedSetUp();
      const bRemove = await answer(removeShift(await at(superAdmin, b.t1), b.key, { version: b.s2.shift.version }));
      const bPublish = await answer(publishAs(await at(superAdmin, b.t1), b.H, b.m));
      await deliverNotifications();
      const bV3 = await v3Changes(b.H, b.m);
      const bOpen = await system((tx) =>
        tx.shiftChange.findMany({
          where: { shiftKey: b.key, requiresAcknowledgment: true, acknowledgedAt: null, supersededById: null },
          select: { id: true },
        }),
      );
      const bTold = await toldOpen(
        b.p.account,
        bV3.map((r) => r.id),
      );

      const line = (rows: Awaited<ReturnType<typeof v3Changes>>) =>
        rows.map((r) => `${r.kind}[${r.changedFields.join('+')}] asks=${r.requiresAcknowledgment}`).join(',') || 'none';
      const obs = `control (note at T0): publish=${kPublish} v3=${line(kV3)} C2 superseded=${kC2.supersededById !== null} told changed-info-open=${kTold} | (a) C2 deadline=${clockOf(a.c2.deadlineAt)}; at D 13:30 save 09:00=${aSave} preview lines=${JSON.stringify(aLines)} preview.replaces=${aReplaces} publish=${aPublish} v3=${line(aV3)} replaced by v3=${aReplaced} C2 superseded=${aC2.supersededById !== null} confirmed=${aC2.acknowledgedAt !== null} told changed-info-open=${aTold} | (b) at D 13:30 removeShift=${bRemove} publish=${bPublish} v3=${line(bV3)} open changes of the shift after=${bOpen.length} (C2 among them=${bOpen.some((r) => r.id === b.c2.id)}) told changed-info-open=${bTold}`;
      out(`P9-ST ${obs}`);
      expect(
        kPublish === 'ok' &&
          kC2.supersededById === null &&
          kTold === 1 &&
          aSave === 'ok' &&
          aPublish === 'ok' &&
          bRemove === 'ok' &&
          bPublish === 'ok',
        `control ${obs}`,
      ).toBe(true);
      expect(
        {
          aPreviewMatchesPublication: aReplaces === aReplaced,
          aC2Closed: aC2.supersededById !== null || aC2.acknowledgedAt !== null,
          aToldStillWaits: aTold,
          bOpenLeft: bOpen.length,
        },
        `P9-ST ${obs}`,
      ).toEqual({ aPreviewMatchesPublication: true, aC2Closed: true, aToldStillWaits: 0, bOpenLeft: 0 });
    },
    120_000,
  );
});

// ── P9-DC ────────────────────────────────────────────────────────────────

describe('P9-DC one confirmation, three departments', () => {
  // KNOWN-ISSUE: review 09, F-08 (P9-DC)
  it.fails(
    "P9-DC p of department A1 has a shift planned in A2 with an open change; each head's week count against their ADM-06",
    async () => {
      const H = hotelDC;
      const [a1, a2] = H.deps as [string, string];
      const hF = await staff(H, a1);
      const hH = await staff(H, a2);
      await setDepartmentHead(await sa(), newId(), { unitDepartmentId: a1, employeeId: hF.employeeId, effectiveFrom: day(0) });
      await setDepartmentHead(await sa(), newId(), { unitDepartmentId: a2, employeeId: hH.employeeId, effectiveFrom: day(0) });
      clearGrantCache();
      /** A person of A1 with a shift in `shiftDep`, published, its start moved and published again. */
      const openIn = async (shiftDep: string) => {
        const p = await staff(H, a1);
        const m = nextMonday();
        const s = await saveShift(await sa(), newId(), shiftIn(H, p.employeeId, plus(m, 2), { unitDepartmentId: shiftDep }));
        await publishAs(await sa(), H, m);
        await saveShift(await sa(), s.shift.id, {
          ...shiftIn(H, p.employeeId, plus(m, 2), { startTime: '09:00', unitDepartmentId: shiftDep }),
          version: s.shift.version,
        });
        await publishAs(await sa(), H, m);
        return { p, m };
      };
      const counts = async (m: string) => {
        const result: Record<string, { week: number; adm06: number }> = {};
        for (const [name, head] of [
          ['hF', hF],
          ['hH', hH],
        ] as const) {
          const week = await rosterWeek(await as(head.account), H.unitId, m);
          const list = await rosterAcknowledgments(await as(head.account), H.unitId, m, 'open');
          result[name] = { week: week.openConfirmations, adm06: list.counts.open };
        }
        const all = await rosterAcknowledgments(await sa(), H.unitId, m, 'open');
        return { heads: result, saOpen: all.counts.open };
      };
      // Control: the shift in A1, the person's own department.
      const control = await openIn(a1);
      const cCounts = await counts(control.m);
      // Probe: the shift in A2.
      const probe = await openIn(a2);
      const pCounts = await counts(probe.m);
      const agree = (c: typeof cCounts) => Object.values(c.heads).every((h) => h.week === h.adm06);
      const obs = `control (shift in A1): ${JSON.stringify(cCounts)} | probe (p of A1, shift planned in A2): ${JSON.stringify(pCounts)} (week = rosterWeek(head).openConfirmations, adm06 = rosterAcknowledgments(head, 'open').counts.open)`;
      out(`P9-DC ${obs}`);
      expect(cCounts.saOpen === 1 && pCounts.saOpen === 1 && agree(cCounts), `control ${obs}`).toBe(true);
      expect(pCounts.heads, `P9-DC ${obs}`).toEqual({
        hF: { week: pCounts.heads.hF?.adm06, adm06: pCounts.heads.hF?.adm06 },
        hH: { week: pCounts.heads.hH?.adm06, adm06: pCounts.heads.hH?.adm06 },
      });
    },
    90_000,
  );
});
